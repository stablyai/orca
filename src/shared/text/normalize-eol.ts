/** Collapses CRLF pairs to \n and drops one lone trailing \r (a slice boundary can split a pair);
 *  a lone \r inside the text is kept, so texts differing by more than line endings never compare equal. */
export const normalizeEol = (text: string): string => text.replace(/\r\n/g, '\n').replace(/\r$/, '')
