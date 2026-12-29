// How forms write a country: "India", "Indian", "IND", "IN", "+91", "IND (+91)", "India +91"… One table, so a long list is matched
// whichever way it is written, and searched with each of them. Pure; unit-tested.
interface Country {
  names: string[];
  iso2: string;
  iso3: string;
  dial: string;
  /** The word for its people: "Indian". */
  people: string[];
}

const row = (names: string, iso2: string, iso3: string, dial: string, people: string): Country => ({ names: names.split('|'), iso2, iso3, dial, people: people.split('|') });
const COUNTRIES: Country[] = [
  row('India|Republic of India|Bharat', 'IN', 'IND', '91', 'Indian'),
  row('United States|United States of America|USA|US', 'US', 'USA', '1', 'American'),
  row('Canada', 'CA', 'CAN', '1', 'Canadian'),
  row('United Kingdom|Great Britain|UK|England', 'GB', 'GBR', '44', 'British'),
  row('United Arab Emirates|UAE', 'AE', 'ARE', '971', 'Emirati'),
  row('Singapore', 'SG', 'SGP', '65', 'Singaporean'),
  row('Australia', 'AU', 'AUS', '61', 'Australian'),
  row('New Zealand', 'NZ', 'NZL', '64', 'New Zealander'),
  row('Germany', 'DE', 'DEU', '49', 'German'),
  row('France', 'FR', 'FRA', '33', 'French'),
  row('Netherlands|The Netherlands', 'NL', 'NLD', '31', 'Dutch'),
  row('Ireland', 'IE', 'IRL', '353', 'Irish'),
  row('Spain', 'ES', 'ESP', '34', 'Spanish'),
  row('Italy', 'IT', 'ITA', '39', 'Italian'),
  row('Sweden', 'SE', 'SWE', '46', 'Swedish'),
  row('Switzerland', 'CH', 'CHE', '41', 'Swiss'),
  row('Poland', 'PL', 'POL', '48', 'Polish'),
  row('Japan', 'JP', 'JPN', '81', 'Japanese'),
  row('South Korea|Korea Republic of|Republic of Korea', 'KR', 'KOR', '82', 'South Korean|Korean'),
  row('China', 'CN', 'CHN', '86', 'Chinese'),
  row('Hong Kong', 'HK', 'HKG', '852', 'Hongkonger'),
  row('Malaysia', 'MY', 'MYS', '60', 'Malaysian'),
  row('Indonesia', 'ID', 'IDN', '62', 'Indonesian'),
  row('Philippines', 'PH', 'PHL', '63', 'Filipino|Philippine'),
  row('Nepal', 'NP', 'NPL', '977', 'Nepali|Nepalese'),
  row('Bangladesh', 'BD', 'BGD', '880', 'Bangladeshi'),
  row('Sri Lanka', 'LK', 'LKA', '94', 'Sri Lankan'),
  row('Pakistan', 'PK', 'PAK', '92', 'Pakistani'),
  row('Saudi Arabia', 'SA', 'SAU', '966', 'Saudi'),
  row('Qatar', 'QA', 'QAT', '974', 'Qatari'),
  row('Kuwait', 'KW', 'KWT', '965', 'Kuwaiti'),
  row('Oman', 'OM', 'OMN', '968', 'Omani'),
  row('South Africa', 'ZA', 'ZAF', '27', 'South African'),
  row('Brazil', 'BR', 'BRA', '55', 'Brazilian'),
  row('Mexico', 'MX', 'MEX', '52', 'Mexican'),
];

const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}]+/gu, ' ').trim();
const digits = (s: string) => s.replace(/\D/g, '');

/** "India", "ind" or "+91" → the country. Undefined when unknown or shared ("+1"). */
function countryFrom(value: string): Country | undefined {
  const name = letters(value);
  if (name) return COUNTRIES.find((c) => [...c.names, ...c.people, c.iso2, c.iso3].some((n) => letters(n) === name));
  const same = COUNTRIES.filter((c) => c.dial === digits(value));
  return same.length === 1 ? same[0] : undefined;
}

export const knownCountry = (value: string): boolean => countryFrom(value) !== undefined;

/** Only this country's names and codes, in any order ("IN India", "Indian citizen"), and nothing else. */
function namesOnly(text: string, c: Country): boolean {
  let rest = ` ${letters(text)} `.replace(/ (citizens?|citizenship|nationals?|nationality|of|the)(?= )/g, '');
  for (const n of [...c.names, ...c.people, c.iso3, c.iso2].map(letters).sort((a, b) => b.length - a.length)) rest = rest.replace(` ${n} `, ' ');
  return rest.trim() === '';
}

/** The option that means this country or dial code, however it is written. "British Indian Ocean Territory" is not India. */
export function matchCountry(options: string[], value: string): string | undefined {
  const c = countryFrom(value);
  if (!c) return undefined;
  const score = (o: string): number => {
    const [code, name] = [digits(o), letters(o)];
    if (code && code.replace(/^00/, '') !== c.dial) return 0;
    if (name && !namesOnly(o, c)) return 0;
    return (code ? 1 : 0) + (name ? 2 : 0);
  };
  return options.map((o) => ({ o, s: score(o) })).sort((a, b) => b.s - a.s).find((x) => x.s > 0)?.o;
}

/** What to type into a list's search, best first: a list of "IND (+91)" finds nothing for "India". `citizenship`: a list of "Indian" neither. */
export function countrySearches(value: string, citizenship = false): string[] {
  const c = countryFrom(value);
  if (!c) return [value];
  return [...new Set([value, c.names[0]!, ...(citizenship ? [c.people[0]!, c.iso3] : [c.iso3, `+${c.dial}`])])];
}

/** The value is a country or its people in words ("India", "Indian"), so an option that says the other is the same answer. */
export function isCountryWord(value: string): boolean {
  const name = letters(value);
  return name.length > 3 && COUNTRIES.some((c) => [...c.names, ...c.people].some((n) => letters(n) === name));
}

/** "India" → "Indian". */
export const peopleOf = (country: string): string | undefined => countryFrom(country)?.people[0];

/** "Indian" → "India". */
export const countryName = (value: string): string | undefined => countryFrom(value)?.names[0];

/** Both name the same country, in any of its forms. Undefined when either is not known here. */
export function sameCountry(a: string, b: string): boolean | undefined {
  const [x, y] = [countryFrom(a), countryFrom(b)];
  return x && y && x === y ? true : x && y ? false : undefined;
}
