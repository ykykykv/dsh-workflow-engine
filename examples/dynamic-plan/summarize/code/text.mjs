export function summarizeText(value) {
  const note = String(value ?? '').trim()
  const words = note === '' ? 0 : note.split(/\s+/).length
  return { action: 'summarize', note, words, brief: words <= 12 ? note : `${note.split(/\s+/).slice(0, 12).join(' ')} …` }
}
