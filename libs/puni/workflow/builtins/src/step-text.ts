export function stepText(markdown: string): string {
  return markdown.replace(/^---\n[\s\S]*?\n---\n+/u, '');
}
