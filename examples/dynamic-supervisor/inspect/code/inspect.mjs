import { countWords } from './words.mjs'

export default ({ state }) => ({
  value: {
    action: 'inspect',
    note: String(state.note ?? ''),
    words: countWords(state.note),
  },
})
