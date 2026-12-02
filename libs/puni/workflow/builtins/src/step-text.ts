/** A step's instructions as an agent reads them: the `markdown` file without its front matter. */
export function stepText(markdown: string): string {
  return markdown.replace(/^---\n[\s\S]*?\n---\n+/u, '');
}
