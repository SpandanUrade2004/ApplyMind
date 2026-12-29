// How forms write a country: "India", "IND", "IN", "+91", "IND (+91)", "India +91"… One table, so a long list is matched
// whichever way it is written, and searched with each of them. Pure; unit-tested.
interface Country {
  names: string[];
  iso2: string;
  iso3: string;
  dial: string;
}

const row = (names: string, iso2: string, iso3: string, dial: string): Country => ({ names: names.split('|'), iso2, iso3, dial });
const COUNTRIES: Country[] = [
  row('India|Republic of India|Bharat', 'IN', 'IND', '91'),
  row('United States|United States of America|USA|US', 'US', 'USA', '1'),
  row('Canada', 'CA', 'CAN', '1'),
  row('United Kingdom|Great Britain|UK|England', 'GB', 'GBR', '44'),
  row('United Arab Emirates|UAE', 'AE', 'ARE', '971'),
  row('Singapore', 'SG', 'SGP', '65'),
  row('Australia', 'AU', 'AUS', '61'),
  row('New Zealand', 'NZ', 'NZL', '64'),
  row('Germany', 'DE', 'DEU', '49'),
  row('France', 'FR', 'FRA', '33'),
  row('Netherlands|The Netherlands', 'NL', 'NLD', '31'),
  row('Ireland', 'IE', 'IRL', '353'),
  row('Spain', 'ES', 'ESP', '34'),
  row('Italy', 'IT', 'ITA', '39'),
  row('Sweden', 'SE', 'SWE', '46'),
  row('Switzerland', 'CH', 'CHE', '41'),
  row('Poland', 'PL', 'POL', '48'),
  row('Japan', 'JP', 'JPN', '81'),
  row('South Korea|Korea Republic of|Republic of Korea', 'KR', 'KOR', '82'),
  row('China', 'CN', 'CHN', '86'),
  row('Hong Kong', 'HK', 'HKG', '852'),
  row('Malaysia', 'MY', 'MYS', '60'),
  row('Indonesia', 'ID', 'IDN', '62'),
  row('Philippines', 'PH', 'PHL', '63'),
  row('Nepal', 'NP', 'NPL', '977'),
  row('Bangladesh', 'BD', 'BGD', '880'),
  row('Sri Lanka', 'LK', 'LKA', '94'),
  row('Pakistan', 'PK', 'PAK', '92'),
  row('Saudi Arabia', 'SA', 'SAU', '966'),
  row('Qatar', 'QA', 'QAT', '974'),
  row('Kuwait', 'KW', 'KWT', '965'),
  row('Oman', 'OM', 'OMN', '968'),
  row('South Africa', 'ZA', 'ZAF', '27'),
  row('Brazil', 'BR', 'BRA', '55'),
  row('Mexico', 'MX', 'MEX', '52'),
];

const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}]+/gu, ' ').trim();
const digits = (s: string) => s.replace(/\D/g, '');

/** "India", "ind" or "+91" → the country. Undefined when unknown or shared ("+1"). */
function countryFrom(value: string): Country | undefined {
  const name = letters(value);
  if (name) return COUNTRIES.find((c) => [...c.names, c.iso2, c.iso3].some((n) => letters(n) === name));
  const same = COUNTRIES.filter((c) => c.dial === digits(value));
  return same.length === 1 ? same[0] : undefined;
}

/** Only this country's names and codes, in any order ("IN India", "India IND"), and nothing else. */
function namesOnly(text: string, c: Country): boolean {
  let rest = ` ${letters(text)} `;
  for (const n of [...c.names, c.iso3, c.iso2].map(letters).sort((a, b) => b.length - a.length)) rest = rest.replace(` ${n} `, ' ');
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

/** What to type into a list's search, best first: a list of "IND (+91)" finds nothing for "India". */
export function countrySearches(value: string): string[] {
  const c = countryFrom(value);
  return c ? [...new Set([value, c.names[0]!, c.iso3, `+${c.dial}`])] : [value];
}
