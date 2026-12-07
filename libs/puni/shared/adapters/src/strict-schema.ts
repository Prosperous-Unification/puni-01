type Schema = Readonly<Record<string, unknown>>;

const unstrictKeywords = [
  'allOf',
  'not',
  'if',
  'then',
  'else',
  'patternProperties',
  'dependentRequired',
  'dependentSchemas',
  'unevaluatedProperties',
  'unevaluatedItems',
  'propertyNames',
  'prefixItems',
];

const rebuilt = new Set([
  'required',
  'properties',
  'additionalProperties',
  'items',
  'anyOf',
  'oneOf',
  '$defs',
  'definitions',
]);

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function requiredOf(schema: Schema): readonly unknown[] {
  const { required } = schema;
  return isList(required) ? required : [];
}

function describesObject(schema: Schema): boolean {
  const { type } = schema;
  return (
    type === 'object' || (isList(type) && type.includes('object')) || isObject(schema['properties'])
  );
}

function nullable(schema: Schema): Schema {
  if ('const' in schema) {
    const { const: literal, ...rest } = schema;
    return nullable({ ...rest, enum: [literal] });
  }
  const { type, anyOf } = schema;
  const withNull = (values: readonly unknown[]) =>
    values.includes(null) ? values : [...values, null];
  const values = schema['enum'];
  const enumOf = isList(values) ? { enum: withNull(values) } : {};
  if (typeof type === 'string') {
    return type === 'null' ? schema : { ...schema, type: [type, 'null'], ...enumOf };
  }
  if (isList(type)) {
    return { ...schema, type: type.includes('null') ? type : [...type, 'null'], ...enumOf };
  }
  if (isList(anyOf)) return { ...schema, anyOf: [...anyOf, { type: 'null' }] };
  return { anyOf: [schema, { type: 'null' }] };
}

/** Providers that take no union take `{ type: [type, 'null'] }`, which means the same. */
function plainOrNull(branches: readonly Schema[]): Schema | undefined {
  if (branches.length !== 2) return undefined;
  const value = branches.find((branch) => branch['type'] !== 'null');
  const empty = branches.find(
    (branch) => branch['type'] === 'null' && Object.keys(branch).length === 1,
  );
  if (value === undefined || empty === undefined) return undefined;
  const { type } = value;
  const plain = typeof type === 'string' && !['object', 'array', 'null'].includes(type);
  const plainKeywords = !['anyOf', 'oneOf', 'enum', 'const'].some((keyword) => keyword in value);
  return plain && plainKeywords ? { ...value, type: [type, 'null'] } : undefined;
}

function strictMap(value: unknown, path: string): Record<string, Schema> | string {
  if (!isObject(value)) return `${path} is not a map of schemas`;
  const derived: Record<string, Schema> = {};
  for (const [name, schema] of Object.entries(value)) {
    const strict = strictNode(schema, `${path}.${name}`);
    if (typeof strict === 'string') return strict;
    derived[name] = strict;
  }
  return derived;
}

function strictNode(node: unknown, path: string): Schema | string {
  if (!isObject(node)) return `${path} is not a schema object`;
  const unstrict = unstrictKeywords.find((keyword) => keyword in node);
  if (unstrict !== undefined) return `${path} uses ${unstrict}, which a strict schema cannot hold`;
  const derived: Record<string, unknown> = {};
  for (const [keyword, value] of Object.entries(node)) {
    if (!rebuilt.has(keyword)) derived[keyword] = value;
  }
  if (describesObject(node)) {
    const { properties, additionalProperties } = node;
    if (additionalProperties !== false) {
      return `${path} is an object open to other properties (it does not say additionalProperties: false), which a strict schema cannot hold`;
    }
    if (!isObject(properties)) {
      return `${path} is an object naming no properties, which a strict schema cannot hold`;
    }
    const required = requiredOf(node);
    const strictProperties = strictMap(properties, `${path}.properties`);
    if (typeof strictProperties === 'string') return strictProperties;
    for (const [name, schema] of Object.entries(strictProperties)) {
      strictProperties[name] = required.includes(name) ? schema : nullable(schema);
    }
    derived['properties'] = strictProperties;
    derived['required'] = Object.keys(strictProperties);
    derived['additionalProperties'] = false;
  }
  if (node['items'] !== undefined) {
    const items = strictNode(node['items'], `${path}.items`);
    if (typeof items === 'string') return items;
    derived['items'] = items;
  }
  const branches = node['anyOf'] ?? node['oneOf'];
  if (branches !== undefined) {
    if (!isList(branches)) return `${path} has branches that are not a list`;
    const strictBranches: Schema[] = [];
    for (const [index, branch] of branches.entries()) {
      const strict = strictNode(branch, `${path}.anyOf.${String(index)}`);
      if (typeof strict === 'string') return strict;
      strictBranches.push(strict);
    }
    const plain = plainOrNull(strictBranches);
    if (plain !== undefined) return { ...derived, ...plain };
    derived['anyOf'] = strictBranches;
  }
  for (const keyword of ['$defs', 'definitions']) {
    if (node[keyword] === undefined) continue;
    const definitions = strictMap(node[keyword], `${path}.${keyword}`);
    if (typeof definitions === 'string') return definitions;
    derived[keyword] = definitions;
  }
  return derived;
}

/** No strict form where closing the schema would forbid what the task's own schema allows. */
export function strictReplySchema(
  schema: Schema,
): { readonly schema: Schema } | { readonly problem: string } {
  if (!describesObject(schema)) return { problem: 'the reply schema is not an object' };
  const strict = strictNode(schema, 'the reply schema');
  return typeof strict === 'string' ? { problem: strict } : { schema: strict };
}

function resolved(schema: Schema, root: Schema): Schema {
  const reference = schema['$ref'];
  if (typeof reference !== 'string' || !reference.startsWith('#/')) return schema;
  let target: unknown = root;
  for (const step of reference.slice(2).split('/')) {
    target = isObject(target) ? target[step] : undefined;
  }
  return isObject(target) ? target : schema;
}

function belongsTo(
  value: Readonly<Record<string, unknown>>,
  branch: Schema,
  root: Schema,
): boolean {
  const properties = branch['properties'];
  if (!isObject(properties)) return false;
  const required = requiredOf(branch);
  if (!required.every((name) => typeof name === 'string' && name in value)) return false;
  return Object.entries(value).every(([name, entry]) => {
    const property = properties[name];
    if (!isObject(property)) return false;
    if (entry === null && !required.includes(name)) return true;
    const { const: literal, enum: literals } = resolved(property, root);
    if (literal !== undefined && literal !== entry) return false;
    return !isList(literals) || literals.includes(entry);
  });
}

function strippedBy(value: unknown, schema: Schema, root: Schema): unknown {
  const at = resolved(schema, root);
  if (isList(value)) {
    const items = at['items'];
    return isObject(items) ? value.map((entry) => strippedBy(entry, items, root)) : value;
  }
  if (!isObject(value)) return value;
  const branches = at['anyOf'] ?? at['oneOf'];
  if (isList(branches)) {
    const fits = branches.find(
      (branch) => isObject(branch) && belongsTo(value, resolved(branch, root), root),
    );
    return isObject(fits) ? strippedBy(value, fits, root) : value;
  }
  const properties = isObject(at['properties']) ? at['properties'] : {};
  const required = requiredOf(at);
  const kept: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(value)) {
    if (entry === null && !required.includes(name)) continue;
    const property = properties[name];
    kept[name] = isObject(property) ? strippedBy(entry, property, root) : entry;
  }
  return kept;
}

/** A `null` for a property `schema` requires stays. */
export function withoutStrictNulls(reply: unknown, schema: Schema): unknown {
  return strippedBy(reply, schema, schema);
}
