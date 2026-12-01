// What the app says out loud. The phone's English voice reads these, so Hebrew words are spelled
// the way an English reader would sound them out.

export const ALIYAH_SAY = ['', 'Ree-shone', 'Shay-nee', 'Shlee-shee', 'Reh-vee-ee', 'Kha-mee-shee', 'Shee-shee', 'Sh-vee-ee', 'Maftir'];

const TROP_SAY: Record<string, string> = {
  sof_pasuk: 'sof pah-sook', esnachta: 'es-nakh-ta', segol: 'seh-gole', shalsheles: 'shal-sheh-les',
  zakef_katon: 'zah-keff kah-tone', zakef_godol: 'zah-keff go-dole', tipcha: 'tip-kha', revii: 'reh-vee-ee',
  zarka: 'zar-ka', pashta: 'pash-ta', yesiv: 'yeh-tiv', tevir: 'teh-veer', geresh: 'geh-resh',
  gershayim: 'ger-shah-yim', karnei_para: 'kar-nay pah-ra', telisha_gedola: 'teh-lee-sha geh-doe-la',
  pazer: 'pah-zer', munach_legarmeh: 'moo-nakh leh-gar-meh', munach: 'moo-nakh', mahpach: 'mah-pakh',
  mercha: 'mer-kha', mercha_kefula: 'mer-kha keh-foo-la', darga: 'dar-ga', kadma: 'kad-ma',
  telisha_ketana: 'teh-lee-sha keh-ta-na', yerach_ben_yomo: 'yeh-rakh ben yo-mo',
};

const ORD = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
  'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth',
  'nineteenth', 'twentieth'];

export const tropSay = (code: string) => TROP_SAY[code] || code.replace(/_/g, ' ');
export const ordinal = (n: number) => (n < ORD.length ? `the ${ORD[n]} word` : `word ${n}`);

/** Transliteration from data.json ("vay·*yei·shev") -> something the English voice can say. */
export function wordSay(tr: string): string {
  // Divine names are stored already as "Hashem" / "[Elokim]"; never spell out anything else.
  return tr
    .replace(/[*[\]]/g, '')
    .replace(/ᵉ/g, 'e')
    .replace(/ō/g, 'o')
    .replace(/·/g, '-')
    .replace(/-+/g, '-');
}

export const pasukSay = (aliyah: number, n: number) => `${ALIYAH_SAY[aliyah]}, pah-sook ${n}.`;

const GOOD = ['Good.', 'Good.', 'Very good.', "That's right.", 'Good. Next.'];
export const goodSay = () => GOOD[Math.floor(Math.random() * GOOD.length)];
