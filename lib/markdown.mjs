export function withoutComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, '');
}

export function withoutFences(text) {
  return text.replace(/^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1/gm, '');
}
