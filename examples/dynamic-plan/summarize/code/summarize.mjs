import { summarizeText } from './text.mjs'

export default ({ state }) => ({ value: summarizeText(state.note) })
