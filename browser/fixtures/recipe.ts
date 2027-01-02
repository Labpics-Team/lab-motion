/** Извлекаем целый блок, не меняя переводы строк внутри исполняемого примера. */
export function typescriptRecipe(markdown: string, name: string): string {
  for (const [, source] of markdown.matchAll(/^```typescript\r?\n([\s\S]*?)\r?\n```\r?$/gm)) {
    if (source?.includes(`export function ${name}(`)) return source;
  }
  throw new Error(`В документации нет рецепта ${name}`);
}
