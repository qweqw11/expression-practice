// Send only training context, excluding audio URLs, raw media and UI-only fields.
export function trainingHistory(messages) {
  return messages.map(({ role, text, stage, question, feedback, speechFeedback, questionCard }) => ({
    role, text,
    ...(stage ? { stage } : {}),
    ...(question ? { question } : {}),
    ...(role === 'assistant' && feedback ? { feedback } : {}),
    ...(role === 'assistant' && speechFeedback ? { speechFeedback: {
      evidenceIds: speechFeedback.evidenceIds, observation: speechFeedback.observation,
      action: speechFeedback.action, check: speechFeedback.check,
    } } : {}),
    ...(role === 'assistant' && questionCard ? { questionCard } : {}),
  }));
}
