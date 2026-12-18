// zxing-wasm 3.1.9, MIT. Load the bundled reader exclusively from this origin.
// Decoded values are data, never URLs, and are not logged or persisted.
importScripts('./assets/zxing-reader.js');
const local = new URL('./assets/zxing_reader.wasm', self.location.href).href;
ZXingWASM.prepareZXingModule({overrides:{locateFile:() => local}});
self.onmessage = async ({data:bitmap}) => {
  const values = [];
  try {
    const scale = Math.min(1,2800/Math.max(bitmap.width,bitmap.height));
    const canvas = new OffscreenCanvas(Math.ceil(bitmap.width*scale), Math.ceil(bitmap.height*scale));
    const ctx = canvas.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const image = ctx.getImageData(0,0,canvas.width,canvas.height);
    for (const result of await ZXingWASM.readBarcodes(image,{formats:['QRCode'],tryHarder:true})) {
      if (result.text.startsWith('A:')) values.push(result.text);
    }
  } finally { bitmap.close(); self.postMessage(values); }
};
