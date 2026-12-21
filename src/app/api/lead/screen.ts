// Match a pitch AND its sales context in the same field. A customer might
// mention an ad, reviews, a missed call or several site links on their own.
const pitches: [RegExp, RegExp][] = [
  // Website previews, ad campaigns and lead generation.
  [/\b(?:websites?|web design|landing page|built .{0,50}a site)\b/,
    /\b(?:free (?:live )?(?:preview|demo)|bring in more calls|more (?:booked jobs|website visitors)|into booked jobs|put it live|free website audit)\b/],
  [/\b(?:i|we) (?:build|design|sell) websites\b/, /\b(?:see for yourself|our portfolio|book a call|your business)\b/],
  [/\b(?:free (?:facebook|google) ad|(?:built|created|designed|redesigned) (?:you |your business )?a (?:new )?website)\b/,
    /\b(?:for (?:you|southern buck lawn)|ready to run|send it over|take a look|see it)\b/],
  [/\b(?:seo|backlinks?|search engine optimization|google (?:maps |search )?rankings?|first page of google|rank (?:higher|your (?:site|website))|web design|digital marketing)\b/,
    /\b(?:we (?:can help|specialize|offer)|i can help|boost your|free (?:seo )?(?:audit|consultation|trial)|grow your business|book a call|increase your|would you be interested)\b/],
  [/\b(?:more|exclusive|qualified) (?:[a-z-]+ ){0,2}(?:leads|bookings|customers)\b/,
    /\b(?:we (?:can get you|help|generate)|i can (?:get|bring)|grow your business|guaranteed|pay per lead|book a call|would you be interested|are you interested|take on more)\b/],

  // Automated receptionists, sales demos and reputation management.
  [/\b(?:ai (?:voice|agent|receptionist|assistant|chatbot)|digital team member|missed calls|chat widget|answer your phone|answers? your customers)\b/,
    /\b(?:trained it|around the clock|free trial|free (?:live )?preview|for local businesses|set (?:this|that|it) up for you|try it|book a demo)\b/],
  [/\b(?:negative reviews|google reviews|online reputation|review removed)\b/,
    /\b(?:no removal|we specialize in removing|no upfront payment|protect your online reputation|automatically asks? (?:happy )?customers)\b/],
  [/\b(?:free|quick|personalized|custom) demo\b/,
    /\b(?:i|we)(?:'ve)? (?:made|built|prepared|recorded|created)\b/],

  // Directory solicitations and mass outreach with opt-out instructions.
  [/\b(?:your listing|a listing on|add your business|a marketplace for|interview business owners)\b/,
    /\b(?:claim (?:it|your|now)|leads go directly|no commission|free to join|set your own price|grow your business)\b/],
  [/\b(?:unsubscribe|opt[- ]out|reply (?:with )?["']?(?:stop|no thanks)|won't hear from me again)\b/,
    /\b(?:your business|your customers|sales executive|discount code|your callers|more leads|here's how it sounds|book a demo)\b/],
];

export function isSalesPitch(value: string) {
  const normalized = value.normalize('NFKC').toLowerCase()
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ');
  if (!pitches.some(([topic, offer]) => topic.test(normalized) && offer.test(normalized))) return false;

  // Favor an explicit request for property work, even if the customer works
  // in marketing. Don't use the default service dropdown as evidence of intent.
  const work = /\b(?:mow(?:ing|ed)?|lawn (?:care|service)|yard (?:work|cleanup)|landscap(?:ing|e lighting)|mulch|hedges?|flower beds?|irrigation|grounds maintenance|property preservation|trash[- ]out)\b(?! (?:leads|customers|bookings)\b)/;
  const request = /\b(?:i need|we need|looking for|can you|could you|please (?:quote|bid)|requesting (?:a )?(?:quote|bid))\b/;
  return !normalized.split(/[.!?]/).some(sentence => {
    const start = sentence.search(request);
    return start >= 0 && work.test(sentence.slice(start, start + 120));
  });
}
