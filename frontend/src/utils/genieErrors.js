export function detectGenieResponseLanguage(message, _speechLanguage = 'en-IN', previousLanguage = 'en-IN') {
  const text = String(message || '');
  if (/\b(?:answer|reply|speak) in hindi\b|\bhindi mein\b|\bhindi me\b|हिंदी में जवाब|हिंदी में बोल/i.test(text)) return 'hi-IN';
  if (/\b(?:answer|reply|speak) in english\b|\benglish mein\b|\benglish me\b|अंग्रेज़ी में जवाब|अंग्रेजी में जवाब|english mein jawab/i.test(text)) return 'en-IN';
  if (/[\u0900-\u097f]/.test(text)) return 'hi-IN';
  if (/\b(?:mujhe|chahiye|chahie|hai|karo|batao|khana|mangwao|mein|mera|meri|kya)\b/i.test(text)) return 'hinglish';
  if (/\b(?:pehla|pehli|doosra|dusra|dusri|wala|wali|karo|hai|mein)\b/i.test(text)) return 'hinglish';
  const shortReply = /^(?:yes|yeah|yep|no|okay|ok|one|first|second|third|fourth|option\s+\d+|\d+|that one|this one|the first one|the second one|add one|एक|हाँ|नहीं)[.!? ]*$/i.test(text.trim());
  if (shortReply && ['hi-IN', 'hinglish'].includes(previousLanguage)) return previousLanguage;
  return 'en-IN';
}

export function genieErrorMessage(error, language = 'en-IN') {
  const localized = (english, hindi, hinglish) => language === 'hi-IN' ? hindi : language === 'hinglish' ? hinglish : english;
  if (error?.code === 'LLM_INPUT_BUDGET_EXCEEDED') return localized(
    'This conversation has too much context for Genie to process. Start a new chat and resend your latest request; no cart change was made.',
    'इस बातचीत में Genie के लिए बहुत अधिक संदर्भ है। नई चैट शुरू करके अनुरोध फिर भेजें; कार्ट में कोई बदलाव नहीं हुआ।',
    'Is chat mein Genie ke liye bahut zyada context hai. New chat mein request bhejein; cart change nahi hua.');
  if (error?.code === 'LLM_RATE_LIMITED' || error?.status === 429) return localized(
    'Genie is rate limited right now. Please wait a little before sending another message.',
    'Genie पर अभी अनुरोध सीमा लागू है। कृपया थोड़ी देर बाद संदेश भेजें।',
    'Genie par abhi request limit hai. Please thodi der baad message bhejein.');
  if (error?.code === 'LLM_TIMEOUT' || error?.code === 'BACKEND_TIMEOUT' || error?.status === 504) return localized(
    'Genie took too long to respond. Your request was not retried; check the cart before trying again.',
    'Genie को जवाब देने में अधिक समय लगा। अनुरोध दोबारा नहीं भेजा गया; फिर से कोशिश करने से पहले कार्ट जाँचें।',
    'Genie ko respond karne mein zyada time laga. Request retry nahi hui; dobara try karne se pehle cart check karein.');
  if (error?.code === 'STREAM_TIMEOUT') return localized(
    'Genie took too long to finish. Check your cart before retrying; the same request ID protects retries from duplicate actions.',
    'Genie अनुरोध पूरा नहीं कर सका। फिर से कोशिश करने से पहले कार्ट जाँचें; वही अनुरोध ID दोहराई गई कार्रवाई रोकती है।',
    'Genie ko finish karne mein zyada time laga. Retry se pehle cart check karein; same request ID duplicate action rokta hai.');
  if (error?.code === 'LLM_AUTHENTICATION_FAILED' || error?.code === 'LLM_INVALID_REQUEST_OR_MODEL') return localized(
    'Genie could not use its configured AI service. No cart change was made; please contact the project owner.',
    'Genie अपनी कॉन्फ़िगर की गई AI सेवा का उपयोग नहीं कर सका। कार्ट नहीं बदला; प्रोजेक्ट मालिक से संपर्क करें।',
    'Genie configured AI service use nahi kar saka. Cart change nahi hua; project owner se contact karein.');
  if (error?.code === 'LLM_OUTPUT_TRUNCATED' || error?.code === 'LLM_INVALID_TOOL_HISTORY') return localized(
    'Genie could not safely finish processing this request. Check your current cart before retrying, or start a new chat.',
    'Genie इस अनुरोध को सुरक्षित रूप से पूरा नहीं कर सका। फिर से कोशिश करने से पहले कार्ट जाँचें या नई चैट शुरू करें।',
    'Genie request safely finish nahi kar saka. Retry se pehle cart check karein ya new chat shuru karein.');
  if (error?.code === 'LLM_UNAVAILABLE' || error?.code === 'LLM_RETRY_DEADLINE_EXCEEDED') return localized(
    'Genie could not reach its AI service. No cart change was made; please try again later.',
    'Genie AI सेवा तक नहीं पहुँच सका। कार्ट नहीं बदला; कृपया बाद में कोशिश करें।',
    'Genie AI service tak nahi pahunch saka. Cart change nahi hua; please baad mein try karein.');
  if (error?.code?.startsWith('MCP_')) return localized(
    'Genie could not complete the catalog request. No new cart action was attempted; please try again.',
    'Genie कैटलॉग अनुरोध पूरा नहीं कर सका। कार्ट में कोई नई कार्रवाई नहीं हुई; कृपया फिर से कोशिश करें।',
    'Genie catalog request complete nahi kar saka. Cart mein naya action nahi hua; please dobara try karein.');
  if (error?.status >= 500) return localized(
    'Genie could not complete this request. No automatic retry was made; check the cart before trying again.',
    'Genie अनुरोध पूरा नहीं कर सका। अपने आप दोबारा कोशिश नहीं हुई; फिर से कोशिश करने से पहले कार्ट जाँचें।',
    'Genie request complete nahi kar saka. Automatic retry nahi hui; retry se pehle cart check karein.');
  return error?.message || localized('Something went wrong. Please try again.', 'कुछ गड़बड़ हुई। कृपया फिर से कोशिश करें।', 'Kuch issue hua. Please dobara try karein.');
}
