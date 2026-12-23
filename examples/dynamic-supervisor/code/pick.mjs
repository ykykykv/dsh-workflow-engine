import { chooseAction } from './rules.mjs'

export default ({ state }) => ({ value: chooseAction(state.ledger) })
