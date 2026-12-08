import { describe, expect, test } from 'bun:test';
import { type } from 'arktype';
import { strictReplySchema, withoutStrictNulls } from './strict-schema';

const tea = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    note: { type: 'string' },
    origin: { type: 'string', enum: ['china', 'japan'] },
    steeps: {
      type: 'array',
      items: {
        type: 'object',
        properties: { seconds: { type: 'number' }, temperature: { type: 'number' } },
        required: ['seconds'],
        additionalProperties: false,
      },
    },
    leaf: { $ref: '#/$defs/leaf' },
  },
  required: ['name', 'steeps'],
  additionalProperties: false,
  $defs: {
    leaf: {
      type: 'object',
      properties: { grade: { type: 'string' } },
      required: ['grade'],
      additionalProperties: false,
    },
  },
};

describe('[p20] the strict form of a reply schema', () => {
  test('closes every object, requires every property, and makes the optional ones nullable', () => {
    expect(strictReplySchema(tea)).toEqual({
      schema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          note: { type: ['string', 'null'] },
          origin: { type: ['string', 'null'], enum: ['china', 'japan', null] },
          steeps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                seconds: { type: 'number' },
                temperature: { type: ['number', 'null'] },
              },
              required: ['seconds', 'temperature'],
              additionalProperties: false,
            },
          },
          leaf: { anyOf: [{ $ref: '#/$defs/leaf' }, { type: 'null' }] },
        },
        required: ['name', 'note', 'origin', 'steeps', 'leaf'],
        additionalProperties: false,
        $defs: {
          leaf: {
            type: 'object',
            properties: { grade: { type: 'string' } },
            required: ['grade'],
            additionalProperties: false,
          },
        },
      },
    });
  });

  test('a plain value or null is one nullable type, and other unions stay unions', () => {
    const cup = {
      type: 'object',
      properties: {
        size: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }] },
        kind: { anyOf: [{ type: 'string', enum: ['green'] }, { type: 'null' }] },
        rest: { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }] },
      },
      required: ['size', 'kind', 'rest'],
      additionalProperties: false,
    };
    expect(strictReplySchema(cup)).toEqual({
      schema: {
        ...cup,
        properties: {
          size: { type: ['integer', 'null'], minimum: 1 },
          kind: cup.properties.kind,
          rest: cup.properties.rest,
        },
      },
    });
  });

  test('a reply can leave out an optional literal, and a required one stays itself', () => {
    const task = type({ '+': 'reject', 'keep?': 'true', 'word?': "'a'", kind: "'b'" });
    const json = { ...task.toJsonSchema({ dialect: null }) };

    expect(strictReplySchema(json)).toEqual({
      schema: {
        type: 'object',
        properties: {
          keep: { type: ['boolean', 'null'], enum: [true, null] },
          word: { type: ['string', 'null'], enum: ['a', null] },
          kind: { type: 'string', const: 'b' },
        },
        required: ['kind', 'keep', 'word'],
        additionalProperties: false,
      },
    });
    expect(strictReplySchema({ ...json, properties: { keep: { const: true } } })).toMatchObject({
      schema: { properties: { keep: { anyOf: [{ enum: [true] }, { type: 'null' }] } } },
    });
    const stripped = withoutStrictNulls({ keep: null, word: null, kind: 'b' }, json);
    expect(stripped).toEqual({ kind: 'b' });
    expect(task.allows(stripped)).toBe(true);
  });

  test('a schema a strict schema cannot hold has no strict form, and says why', () => {
    expect(strictReplySchema({ type: 'string' })).toEqual({
      problem: 'the reply schema is not an object',
    });
    expect(strictReplySchema({ type: 'object', additionalProperties: { type: 'string' } })).toEqual(
      {
        problem:
          'the reply schema is an object open to other properties (it does not say additionalProperties: false), which a strict schema cannot hold',
      },
    );
    expect(
      strictReplySchema({
        type: 'object',
        properties: { either: { allOf: [{ type: 'string' }] } },
        additionalProperties: false,
      }),
    ).toEqual({
      problem: 'the reply schema.properties.either uses allOf, which a strict schema cannot hold',
    });
  });

  test("removes the nulls a strict reply gives for optional properties, keeping a required property's", () => {
    const schema = {
      ...tea,
      properties: { ...tea.properties, kept: { type: ['string', 'null'] } },
      required: [...tea.required, 'kept'],
    };
    expect(
      withoutStrictNulls(
        {
          name: 'sencha',
          note: null,
          origin: null,
          steeps: [{ seconds: 60, temperature: null }],
          leaf: { grade: 'first flush' },
          kept: null,
        },
        schema,
      ),
    ).toEqual({
      name: 'sencha',
      steeps: [{ seconds: 60 }],
      leaf: { grade: 'first flush' },
      kept: null,
    });
  });

  test('keeps the nulls the branch a union reply belongs to requires, in either order', () => {
    const a = {
      type: 'object',
      properties: { kind: { const: 'a' }, note: { type: 'string' }, tag: { enum: ['x'] } },
      required: ['kind'],
      additionalProperties: false,
    };
    const b = {
      type: 'object',
      properties: { kind: { const: 'b' }, note: { type: 'null' } },
      required: ['kind', 'note'],
      additionalProperties: false,
    };

    for (const anyOf of [
      [a, b],
      [b, a],
    ]) {
      expect(withoutStrictNulls({ kind: 'b', note: null }, { anyOf })).toEqual({
        kind: 'b',
        note: null,
      });
      expect(withoutStrictNulls({ kind: 'a', note: null, tag: null }, { anyOf })).toEqual({
        kind: 'a',
      });
    }
  });
});
