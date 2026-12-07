/** Schema text for a chance, a probability or a part of a whole: from 0 to 1. */
export const shareSchemaText = '0 <= number <= 1';

/** Schema text for how much a wrong answer costs: the scale is 1 to 10 everywhere. */
export const impactSchemaText = '1 <= number.integer <= 10';

/** Schema text for a whole number from 1, such as a count that cannot be 0. */
export const countFromOneSchemaText = 'number.integer >= 1';
