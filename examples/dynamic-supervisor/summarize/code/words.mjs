export function countWords(value) {
  const text = String(value ?? '').trim()
  return text === '' ? 0 : text.split(/\s+/).length
}
