// Cheap guard before allocating a decoded bitmap. Trust the decoder for
// EXIF orientation and still check the decoded dimensions after this check.
export function imageHeader(bytes: Uint8Array) {
  if (bytes.length<30) return;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u32=(p:number)=>view.getUint32(p);
  if (u32(0)===0x89504e47 && u32(12)===0x49484452) {
    return {width:u32(16),height:u32(20)};
  }
  if (view.getUint16(0)===0x424d && view.getUint32(14,true)>=40) {
    return {width:view.getUint32(18,true),height:Math.abs(view.getInt32(22,true))};
  }
  if (u32(0)===0x52494646 && u32(8)===0x57454250) {
    const tag=u32(12);
    if (tag===0x56503858) {
      const le24=(p:number)=>view.getUint16(p,true)+65536*bytes[p+2]!;
      return {width:le24(24)+1,height:le24(27)+1};
    }
    if (tag===0x5650384c) {
      const packed=view.getUint32(21,true);
      return {width:(packed&16383)+1,height:((packed>>>14)&16383)+1};
    }
    if (tag===0x56503820) return {width:view.getUint16(26,true)&16383,height:view.getUint16(28,true)&16383};
  }
  if(view.getUint16(0)!==0xffd8) return;
  for(let i=2;i+8<bytes.length && bytes[i]===255;) {
    const marker=bytes[++i]!;
    if(marker===255) continue;
    if(marker===0xda || marker===0xd9) return;
    if(marker>=0xc0 && marker<=0xcf && marker!==0xc4 && marker!==0xc8 && marker!==0xcc) {
      return {width:view.getUint16(i+6),height:view.getUint16(i+4)};
    }
    const length=view.getUint16(i+1);
    if(length<2) return;
    i+=length+1;
  }
}
