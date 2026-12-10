// Every Claude model the app calls, in one place, so moving to a newer model
// is a one-line change. Pick by job, not by habit:
//   FAST  - short, cheap, high-volume writing (summaries, nudges, shot lists)
//   SMART - drafting that has to read well (contract sheets, section rewrites)
//   BEST  - long documents where quality is the whole point (proposals, contracts)
export const MODEL_FAST = 'claude-haiku-5-5'
export const MODEL_SMART = 'claude-sonnet-5-5'
export const MODEL_BEST = 'claude-opus-5-5'
