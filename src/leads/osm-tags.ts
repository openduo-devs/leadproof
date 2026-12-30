/** Everyday business words mapped to OpenStreetMap tags. Claude can pass other tags when a type is missing here. */
const TYPES: [RegExp, string[]][] = [
  [/\b(?:restaurants?|bistros?|diners?|eater(?:y|ies)|places to eat)\b/, ['amenity=restaurant']],
  [/\b(?:caf[eé]s?|coffee(?: ?shops?)?|tea ?rooms?)\b/, ['amenity=cafe']],
  [/\b(?:take ?aways?|take ?outs?|fast ?food|pizzerias?|pizza)\b/, ['amenity=fast_food', 'amenity=restaurant']],
  [/\b(?:pubs?|bars?|taverns?)\b/, ['amenity=pub', 'amenity=bar']],
  [/\b(?:bakery|bakeries|bakers?)\b/, ['shop=bakery']],
  [/\b(?:butchers?)\b/, ['shop=butcher']],
  [/\b(?:barbers?|hair ?dressers?|hair ?(?:salons?|stylists?)|salons?)\b/, ['shop=hairdresser']],
  [/\b(?:beauty|nails?|spas?|lash|cosmetics?)\b/, ['shop=beauty', 'leisure=spa']],
  [/\b(?:dentists?|dental|orthodontists?)\b/, ['amenity=dentist', 'healthcare=dentist']],
  [/\b(?:doctors?|gps?|clinics?|medical)\b/, ['amenity=doctors', 'amenity=clinic']],
  [/\b(?:physio\w*|physical therap\w*|chiropract\w*)\b/, ['healthcare=physiotherapist', 'healthcare=chiropractor']],
  [/\b(?:opticians?|optometrists?|eye ?wear)\b/, ['shop=optician']],
  [/\b(?:vets?|veterinar\w*)\b/, ['amenity=veterinary']],
  [/\b(?:pharmac\w*|chemists?)\b/, ['amenity=pharmacy']],
  [/\b(?:plumb\w*)\b/, ['craft=plumber']],
  [/\b(?:electricians?|electrical)\b/, ['craft=electrician']],
  [/\b(?:roof\w*)\b/, ['craft=roofer']],
  [/\b(?:carpenters?|joiners?|cabinet makers?)\b/, ['craft=carpenter', 'craft=joiner']],
  [/\b(?:painters?|decorators?)\b/, ['craft=painter']],
  [/\b(?:hvac|heating|air ?con\w*|cooling)\b/, ['craft=hvac', 'craft=heating_engineer']],
  [/\b(?:builders?|construction|contractors?)\b/, ['craft=builder', 'office=construction_company']],
  [/\b(?:gardeners?|landscap\w*|lawn)\b/, ['craft=gardener']],
  [/\b(?:locksmiths?)\b/, ['craft=locksmith', 'shop=locksmith']],
  [/\b(?:garages?|mechanics?|(?:car|auto) ?(?:repairs?|shops?|service))\b/, ['shop=car_repair']],
  [/\b(?:car ?(?:dealers?|sales))\b/, ['shop=car']],
  [/\b(?:bikes?|bicycles?)\b/, ['shop=bicycle']],
  [/\b(?:florists?|flowers?)\b/, ['shop=florist']],
  [/\b(?:book ?(?:shops?|stores?))\b/, ['shop=books']],
  [/\b(?:cloth(?:es|ing)|boutiques?|fashion)\b/, ['shop=clothes', 'shop=boutique']],
  [/\b(?:jewel\w*)\b/, ['shop=jewelry']],
  [/\b(?:furniture)\b/, ['shop=furniture']],
  [/\b(?:hardware|diy)\b/, ['shop=hardware', 'shop=doityourself']],
  [/\b(?:pets?|groom\w*)\b/, ['shop=pet', 'shop=pet_grooming']],
  [/\b(?:tattoo\w*)\b/, ['shop=tattoo']],
  [/\b(?:laundr\w*|dry ?clean\w*)\b/, ['shop=laundry', 'shop=dry_cleaning']],
  [/\b(?:hotels?|motels?|guest ?houses?|b&bs?|bed and breakfasts?|inns?)\b/, ['tourism=hotel', 'tourism=guest_house', 'tourism=motel']],
  [/\b(?:gyms?|fitness|yoga|pilates)\b/, ['leisure=fitness_centre', 'sport=yoga']],
  [/\b(?:lawyers?|law ?firms?|attorneys?|solicitors?)\b/, ['office=lawyer']],
  [/\b(?:account\w*|bookkeep\w*|tax)\b/, ['office=accountant', 'office=tax_advisor']],
  [/\b(?:estate agents?|real ?estate|realtors?)\b/, ['office=estate_agent']],
  [/\b(?:insurance)\b/, ['office=insurance']],
  [/\b(?:photograph\w*)\b/, ['craft=photographer', 'shop=photo']],
  [/\b(?:nurser(?:y|ies)|kindergartens?|day ?care|child ?care)\b/, ['amenity=kindergarten', 'amenity=childcare']],
  [/\b(?:driving schools?)\b/, ['amenity=driving_school']],
  [/\b(?:brewer(?:y|ies))\b/, ['craft=brewery']],
  [/\b(?:caterers?|catering)\b/, ['craft=caterer']],
  [/\b(?:tailors?|alterations?)\b/, ['craft=tailor', 'shop=tailor']],
];

const TAG = /^(amenity|shop|craft|office|healthcare|leisure|tourism|sport|cuisine)=([a-z][a-z0-9_]{1,40})$/;

export function tagsFor(businessType: string): string[] {
  const text = businessType.toLowerCase();
  const hits = TYPES.filter(([re]) => re.test(text)).flatMap(([, tags]) => tags);
  return [...new Set(hits)].slice(0, 6);
}

/** Only plain key=value tags from known keys pass, so nothing else can enter an Overpass query. */
export function parseTag(tag: string): { key: string; value: string } | null {
  const m = TAG.exec(tag.trim());
  return m ? { key: m[1]!, value: m[2]! } : null;
}
