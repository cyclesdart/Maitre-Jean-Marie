/**
 * Pseudonymisation de base appliquée AVANT tout envoi réseau vers un fournisseur LLM.
 * Défense en profondeur : les outils Hermes ne renvoient déjà que des codes, statuts et références.
 *
 * TODO(juriste) : valider ce périmètre. Ces règles sont des heuristiques (expressions régulières),
 * elles ne garantissent pas l'anonymisation au sens du RGPD. Points à trancher : détection des noms
 * sans civilité, noms de communes, données de santé, transfert vers DeepSeek (hébergement en Chine).
 * Le mapping jeton -> valeur n'est jamais conservé ni renvoyé : le modèle ne manipule que des codes.
 */
const U = 'A-ZÀ-ÖØ-Þ';
const L = 'a-zà-öø-ÿ';

const RULES: Array<{ label: string; re: RegExp }> = [
  { label: 'IBAN', re: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/g },
  { label: 'NUMERO_SENSIBLE', re: /\b[12]\s?\d{2}\s?\d{2}\s?\d{2}\s?\d{3}\s?\d{3}(?:\s?\d{2})?\b/g },
  { label: 'EMAIL', re: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g },
  { label: 'TELEPHONE', re: /(?:\+|00)\d{1,3}[\s.-]?\(?\d\)?(?:[\s.-]?\d{2,3}){3,5}|\b0[1-9](?:[\s.-]?\d{2}){4}\b/g },
  {
    label: 'ADRESSE',
    re: new RegExp(
      `\\b\\d{1,4}\\s?(?:bis|ter)?,?\\s+(?:rue|avenue|av\\.|boulevard|bd|chemin|impasse|all[ée]e|place|route|quai|lotissement|r[ée]sidence|cit[ée])\\s[^,\\n"]{2,60}`,
      'gi'
    ),
  },
  { label: 'ADRESSE', re: new RegExp(`\\b\\d{5}\\s+[${U}][${U}${L}'’-]+`, 'g') },
  {
    label: 'PERSONNE',
    re: new RegExp(
      `\\b(?:M\\.|Mme|Mlle|Monsieur|Madame|Mademoiselle|Ma[iî]tre|Me|Dr)\\s+[${U}][${U}${L}'’-]+(?:\\s+[${U}][${U}${L}'’-]+){0,2}`,
      'g'
    ),
  },
  // « DUPONT Jean », « DUPONT-MARTIN Jean-Pierre »
  {
    label: 'PERSONNE',
    re: new RegExp(`\\b[${U}]{2,}(?:[-'’][${U}]+)*\\s+[${U}][${L}]+(?:-[${U}][${L}]+)?\\b`, 'g'),
  },
];

export class Pseudonymizer {
  private readonly tokens = new Map<string, string>();
  private readonly counters = new Map<string, number>();

  text(input: string): string {
    let out = input;
    for (const rule of RULES) {
      out = out.replace(rule.re, (match) => this.token(rule.label, match));
    }
    return out;
  }

  private token(label: string, value: string): string {
    const key = `${label}:${value.toLowerCase()}`;
    const existing = this.tokens.get(key);
    if (existing) return existing;
    const n = (this.counters.get(label) ?? 0) + 1;
    this.counters.set(label, n);
    const token = `[${label}_${n}]`;
    this.tokens.set(key, token);
    return token;
  }
}

export function pseudonymizeText(input: string): string {
  return new Pseudonymizer().text(input);
}
