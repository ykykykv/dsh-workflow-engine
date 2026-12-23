const note = process.argv[2] ?? ''
const words = note.trim() === '' ? 0 : note.trim().split(/\s+/).length
console.log(JSON.stringify({ action: 'inspect', note, chars: note.length, words }))
