/** Regenerate runtime derivatives from the selected Prayer + Church SVG masters. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
const root = fileURLToPath(new URL('../', import.meta.url));
const backend = await fs.access(path.join(root, 'nest-cli.json')).then(() => true, () => false);
const brand = path.join(root, backend ? 'src/assets/brand' : 'public/brand');
const masters = path.join(brand, 'masters');
await fs.mkdir(brand, { recursive: true });
for (const kind of ['symbol', 'wordmark', 'combined']) {
  for (const [tone, selected] of [['navy', 'full-color'], ['light', 'reverse']]) {
    const input = path.join(masters, `${kind}-${selected}.svg`);
    const output = `belivrhq-${kind}-${tone}`;
    await fs.copyFile(input, path.join(brand, `${output}.svg`));
    await sharp(input, { density: 192 }).trim().resize({ width: kind === 'symbol' ? 512 : 1200 }).png().toFile(path.join(brand, `${output}.png`));
  }
}
for (const [target, source] of [['lockup-navy','wordmark-navy'], ['lockup-light','wordmark-light']]) {
  for (const ext of ['svg','png']) await fs.copyFile(path.join(brand,`belivrhq-${source}.${ext}`),path.join(brand,`belivrhq-${target}.${ext}`));
}
for (const name of ['logo','emblem']) {
  await sharp(path.join(brand,'belivrhq-symbol-navy.png')).resize(512,512,{fit:'contain',background:'#00000000'}).png().toFile(path.join(brand,`belivrhq-${name}.png`));
}
for (const [name, tone, background] of [['light','navy','#F7F3EB'],['dark','light','#182321']]) {
  await sharp(path.join(brand,`belivrhq-wordmark-${tone}.png`)).flatten({background}).png().toFile(path.join(brand,`belivrhq-logoname-${name}.png`));
}
await sharp(path.join(brand,'belivrhq-wordmark-navy.png')).resize({width:600}).flatten({background:'#FFFFFF'}).png().toFile(path.join(brand,'belivrhq-wordmark-email.png'));
if (backend) {
  const pdf=path.join(root,'src/assets/pdf');
  await fs.mkdir(pdf,{recursive:true});
  await fs.copyFile(path.join(brand,'belivrhq-lockup-light.png'),path.join(pdf,'belivrhq-lockup-light.png'));
  await fs.copyFile(path.join(brand,'belivrhq-lockup-light.png'),path.join(pdf,'churchos-lockup-light.png'));
} else {
  const publicDir=path.join(root,'public');
  // PNG entries must carry RGBA for Next's ICO decoder, including opaque icons.
  const icoSizes=[16,32,48,64];
  const entries=await Promise.all(icoSizes.map(size=>sharp(path.join(masters,'favicon-light.svg')).resize(size,size).ensureAlpha().png().toBuffer()));
  const header=Buffer.alloc(6+16*entries.length);header.writeUInt16LE(1,2);header.writeUInt16LE(entries.length,4);
  let offset=header.length;
  entries.forEach((bytes,i)=>{const at=6+i*16;header[at]=icoSizes[i];header[at+1]=icoSizes[i];header.writeUInt16LE(1,at+4);header.writeUInt16LE(32,at+6);header.writeUInt32LE(bytes.length,at+8);header.writeUInt32LE(offset,at+12);offset+=bytes.length;});
  await fs.writeFile(path.join(root,'src/app/favicon.ico'),Buffer.concat([header,...entries]));

  await fs.mkdir(path.join(publicDir,'icons'),{recursive:true});
  for (const tone of ['light','dark']) {
    await fs.copyFile(path.join(masters,`favicon-${tone}.svg`),path.join(brand,`favicon-${tone}.svg`));
  }
  for (const size of [32,64,128,256]) {
    await sharp(path.join(masters,'favicon-light.svg')).resize(size,size).png().toFile(path.join(publicDir,`favicon-${size}.png`));
  }
  for (const size of [192,512]) {
    for (const prefix of ['icon','maskable']) {
      await sharp(path.join(masters,'app-icon-light.svg')).resize(size,size).png().toFile(path.join(publicDir,'icons',`${prefix}-${size}x${size}.png`));
    }
  }
  await sharp(path.join(masters,'app-icon-light.svg')).resize(180,180).png().toFile(path.join(publicDir,'apple-touch-icon.png'));
  await sharp(path.join(masters,'favicon-light.svg')).resize(256,256).png().toFile(path.join(brand,'belivrhq-favicon.png'));
  await sharp(path.join(masters,'favicon-dark.svg')).resize(256,256).png().toFile(path.join(brand,'belivrhq-favicon-white.png'));
  await sharp(path.join(masters,'app-icon-light.svg')).resize(512,512).png().toFile(path.join(root,'src/app/icon.png'));
  await fs.mkdir(path.join(publicDir,'auth'),{recursive:true});
  await fs.copyFile(path.join(brand,'belivrhq-wordmark-navy.svg'),path.join(publicDir,'auth/logo.svg'));
  // Retain issued/public legacy asset URLs, backed by the selected artwork.
  for (const suffix of ['logo','emblem','favicon','favicon-white','lockup-light','lockup-navy','logoname-light','logoname-dark']) {
    if (path.basename(root) === 'BelivrHQ-Web') await fs.copyFile(path.join(brand,`belivrhq-${suffix}.png`),path.join(brand,`churchos-${suffix}.png`));
  }
}
console.log(`Selected Prayer + Church assets generated locally for ${path.basename(root)}.`);
