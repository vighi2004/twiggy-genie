export function genieErrorMessage(error) {
  if (error?.code === 'LLM_INPUT_BUDGET_EXCEEDED') return 'This conversation has too much context for Genie to process. Start a new chat and resend your latest request; no cart change was made.';
  if (error?.code === 'LLM_RATE_LIMITED' || error?.status === 429) return 'Genie is rate limited right now. Please wait a little before sending another message.';
  if (error?.code === 'LLM_TIMEOUT' || error?.code === 'BACKEND_TIMEOUT' || error?.status === 504) return 'Genie took too long to respond. Your request was not retried; check the cart before trying again.';
  if (error?.code === 'LLM_AUTHENTICATION_FAILED' || error?.code === 'LLM_INVALID_REQUEST_OR_MODEL') return 'Genie could not use its configured AI service. No cart change was made; please contact the project owner.';
  if (error?.code === 'LLM_OUTPUT_TRUNCATED' || error?.code === 'LLM_INVALID_TOOL_HISTORY') return 'Genie could not safely finish processing this request. Check your current cart before retrying, or start a new chat.';
  if (error?.code === 'LLM_UNAVAILABLE' || error?.code === 'LLM_RETRY_DEADLINE_EXCEEDED') return 'Genie could not reach its AI service. No cart change was made; please try again later.';
  if (error?.code?.startsWith('MCP_')) return 'Genie could not complete the catalog request. No new cart action was attempted; please try again.';
  return error?.status >= 500 ? 'Genie could not complete this request. No automatic retry was made; check the cart before trying again.'
    : error?.message || 'Something went wrong. Please try again.';
}
