from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools import subset
from fontTools.merge import Merger
import sys
root=Path(sys.argv[1]).resolve() if len(sys.argv)>1 else Path(__file__).resolve().parents[2]
kit=root/'BelivrHQ-Brand-Kit-Prayer-Church/06-colors-and-fonts/fonts'
for weight,label in [(400,'Regular'),(700,'Bold')]:
 f=TTFont(kit/'inter-variable.ttf')
 axes={a.axisTag:(weight if a.axisTag=='wght' else a.defaultValue) for a in f['fvar'].axes}
 f=instantiateVariableFont(f,axes,inplace=True)
 cmap=f.getBestCmap()
 # Supplement only codepoints absent from Inter; Inter's own glyphs win.
 fallback=TTFont(root/f'BelivrHQ-Backend/src/assets/pdf/DejaVuSans{"-Bold" if weight==700 else ""}.ttf')
 extra=set(fallback.getBestCmap())-set(cmap)
 sub=subset.Subsetter();sub.populate(unicodes=extra);sub.subset(fallback)
 for font in [f,fallback]:
  for table in ['MATH','BASE','JSTF','DSIG']:
   if table in font:del font[table]
 f.save('/tmp/bhq-inter.ttf');fallback.save('/tmp/bhq-fallback.ttf')
 merged=Merger().merge(['/tmp/bhq-inter.ttf','/tmp/bhq-fallback.ttf'])
 for record in merged['name'].names:
  if record.nameID in (1,4,6):record.string=(f'BelivrHQPrint-{label}' if record.nameID==6 else f'BelivrHQ Print {label}').encode(record.getEncoding(),errors='replace')
 output_dir=Path(sys.argv[2]) if len(sys.argv)>2 else Path('/tmp')
 output_dir.mkdir(parents=True,exist_ok=True)
 output=output_dir/f'BelivrHQPrint-{label}.ttf';merged.save(output)
 result=TTFont(output)
 assert set(cmap)<=set(result.getBestCmap())
 assert extra<=set(result.getBestCmap())
 print(label,len(cmap),len(extra),output.stat().st_size)
