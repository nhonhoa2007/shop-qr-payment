/** Literal case-insensitive substring pattern independent of database locale.
 * Every user character is escaped; only finite case alternatives are added. */
export function unicodeLiteralPattern(input:string):string {
  if(input.length>120)throw new RangeError('Search must not exceed 120 characters');
  const escape=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  return Array.from(input).map(character=>{
    const variants=[...new Set([character.toLocaleLowerCase('vi-VN'),character.toLocaleUpperCase('vi-VN')])];
    return variants.length===1?escape(variants[0]):`(${variants.map(escape).join('|')})`;
  }).join('');
}
