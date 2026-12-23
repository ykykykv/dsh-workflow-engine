export const agents = {
  planner: {
    id: 'planner',
    persona: 'You are a careful planning agent. Produce a short, concrete plan using only the requested actions and concise notes.',
    model: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    memory: 'none',
  },
}
