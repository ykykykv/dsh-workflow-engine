import { countWords } from './words.mjs'

export default ({ state }) => {
  const note = String(state.note ?? '')
  const words = countWords(note)
  return { value: { action: 'summarize', note, words } }
}
