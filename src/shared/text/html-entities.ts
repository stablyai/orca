// Each entry ends with the one UTF-16 character its name represents.
function parseNamedEntities(data: string): Map<string, string> {
  const map = new Map<string, string>()
  const len = data.length
  let start = 0
  while (start < len) {
    let end = data.indexOf(' ', start)
    if (end === -1) {
      end = len
    }
    if (end > start + 1) {
      map.set(data.slice(start, end - 1), data.slice(end - 1, end))
    }
    start = end + 1
  }
  return map
}

const NAMED_HTML_ENTITY_DATA =
  'amp& lt< gt> quot" apos\' nbsp\u00a0 ndash– mdash— hellip… lsquo‘ rsquo’ sbquo‚ ldquo“ rdquo” bdquo„ laquo« raquo» lsaquo‹ rsaquo› middot· bull• copy© reg® trade™ times× deg° euro€ pound£ yen¥ cent¢ sect§ para¶ rarr→ larr← rArr⇒ lArr⇐ Rarr↠ Larr↞ Lt≪ Gt≫'

// HTML 4 plus printable ASCII, Latin-1 and Dingbat aliases. The full HTML 5 table exceeds worker budgets.
const MARKDOWN_ENTITY_DATA =
  'excl! QUOT" num# dollar$ percnt% AMP& lpar( rpar) ast* midast* plus+ comma, period. sol/ ' +
  'colon: semi; LT< equals= GT> quest? commat@ lbrack[ lsqb[ bsol\\ rbrack] rsqb] Hat^ UnderBar_ ' +
  'lowbar_ DiacriticalGrave` grave` lbrace{ lcub{ VerticalLine| verbar| vert| rbrace} rcub} ' +
  'NonBreakingSpace\u00a0 iexcl¡ curren¤ brvbar¦ Dot¨ DoubleDot¨ die¨ uml¨ COPY© ordfª not¬ ' +
  'shy\u00ad REG® circledR® macr¯ strns¯ PlusMinus± plusmn± pm± sup2² sup3³ DiacriticalAcute´ ' +
  'acute´ microµ CenterDot· centerdot· Cedilla¸ cedil¸ sup1¹ ordmº frac14¼ frac12½ half½ frac34¾ ' +
  'iquest¿ AgraveÀ AacuteÁ AcircÂ AtildeÃ AumlÄ AringÅ angstÅ AEligÆ CcedilÇ EgraveÈ EacuteÉ ' +
  'EcircÊ EumlË IgraveÌ IacuteÍ IcircÎ IumlÏ ETHÐ NtildeÑ OgraveÒ OacuteÓ OcircÔ OtildeÕ OumlÖ ' +
  'OslashØ UgraveÙ UacuteÚ UcircÛ UumlÜ YacuteÝ THORNÞ szligß agraveà aacuteá acircâ atildeã ' +
  'aumlä aringå aeligæ ccedilç egraveè eacuteé ecircê eumlë igraveì iacuteí icircî iumlï ethð ' +
  'ntildeñ ograveò oacuteó ocircô otildeõ oumlö div÷ divide÷ oslashø ugraveù uacuteú ucircû uumlü ' +
  'yacuteý thornþ yumlÿ ' +
  'AlphaΑ BetaΒ GammaΓ DeltaΔ EpsilonΕ ZetaΖ EtaΗ ThetaΘ IotaΙ KappaΚ LambdaΛ MuΜ NuΝ XiΞ ' +
  'OmicronΟ PiΠ RhoΡ SigmaΣ TauΤ UpsilonΥ PhiΦ ChiΧ PsiΨ OmegaΩ alphaα betaβ gammaγ deltaδ ' +
  'epsilonε zetaζ etaη thetaθ iotaι kappaκ lambdaλ muμ nuν xiξ omicronο piπ rhoρ sigmafς sigmaσ ' +
  'tauτ upsilonυ phiφ chiχ psiψ omegaω thetasymϑ upsihϒ pivϖ ' +
  'OEligŒ oeligœ ScaronŠ scaronš YumlŸ fnofƒ circˆ tilde˜ ensp\u2002 emsp\u2003 thinsp\u2009 ' +
  'zwnj\u200c zwj\u200d lrm\u200e rlm\u200f dagger† Dagger‡ permil‰ prime′ Prime″ oline‾ frasl⁄ ' +
  'imageℑ weierp℘ realℜ alefsymℵ uarr↑ darr↓ harr↔ crarr↵ uArr⇑ dArr⇓ hArr⇔ forall∀ part∂ exist∃ ' +
  'empty∅ nabla∇ isin∈ notin∉ ni∋ prod∏ sum∑ minus− lowast∗ radic√ prop∝ infin∞ ang∠ and∧ or∨ ' +
  'cap∩ cup∪ int∫ there4∴ sim∼ cong≅ asymp≈ ne≠ equiv≡ le≤ ge≥ sub⊂ sup⊃ nsub⊄ sube⊆ supe⊇ oplus⊕ ' +
  'otimes⊗ perp⊥ sdot⋅ lceil⌈ rceil⌉ lfloor⌊ rfloor⌋ loz◊ spades♠ clubs♣ hearts♥ diams♦ lang⟨ ' +
  'rang⟩ ' +
  'check✓ checkmark✓ cross✗ malt✠ maltese✠ sext✶ VerticalSeparator❘ lbbrk❲ rbbrk❳'

let namedHtmlEntities: Map<string, string> | null = null
let markdownNames: Map<string, string> | null = null

function getNamedHtmlEntities(): Map<string, string> {
  return (namedHtmlEntities ??= parseNamedEntities(NAMED_HTML_ENTITY_DATA))
}

function getMarkdownNames(): Map<string, string> {
  return (markdownNames ??= parseNamedEntities(MARKDOWN_ENTITY_DATA))
}

// HTML interprets legacy numeric references 0x80-0x9f as Windows-1252 characters.
const WIN1252_REPLACEMENTS = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ'
const HTML_ENTITY_RE = /&(?:#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi

/** Markdown names are case sensitive. Controls and Unicode noncharacters become U+FFFD. */
export function decodeMarkdownEntity(entity: string): string {
  return decodeHtmlEntity(entity, true)
}

function decodeHtmlEntity(entity: string, strict: boolean): string {
  const body = entity.slice(1, -1)
  if (body.charCodeAt(0) !== 35) {
    const named = getNamedHtmlEntities()
    return (
      named.get(body) ??
      (strict
        ? getMarkdownNames().get(body)
        : (named.get(body.toLowerCase()) ?? getMarkdownNames().get(body))) ??
      entity
    )
  }
  // The leading zero makes #x41 a hex number and leaves #65 decimal.
  const c = Number(`0${body.slice(1)}`)
  // Slack mentions and subagent code spans reserve private-use characters while stripping Markdown.
  if (strict && c >= 0xe000 && c <= 0xf8ff) {
    return entity
  }
  if (
    c === 0 ||
    c > 0x10ffff ||
    (c >= 0xd800 && c <= 0xdfff) ||
    (strict &&
      (c <= 8 ||
        c === 11 ||
        (c >= 14 && c <= 31) ||
        (c >= 127 && c <= 159) ||
        (c >= 0xfdd0 && c <= 0xfdef) ||
        (c & 0xffff) >= 0xfffe))
  ) {
    return '\ufffd'
  }
  return !strict && c >= 0x80 && c <= 0x9f
    ? WIN1252_REPLACEMENTS[c - 0x80]
    : String.fromCodePoint(c)
}

function decodeNonStrictHtmlEntity(entity: string): string {
  return decodeHtmlEntity(entity, false)
}

/** Decodes numeric references and HTML 4 names; any other entity stays literal. */
export function decodeHtmlEntities(text: string): string {
  return text.includes('&') ? text.replace(HTML_ENTITY_RE, decodeNonStrictHtmlEntity) : text
}
