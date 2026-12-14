const GUIDE_TYPES = {
  jpg: ['image/jpeg', 'image/jpg'],
  jpeg: ['image/jpeg', 'image/jpg'],
  png: ['image/png'],
  pdf: ['application/pdf'],
};

export function collectGuides(files) {
  const accepted = [];
  const errors = [];

  for (const file of files) {
    const extension = /\.([a-z]+)$/i.exec(file.name)?.[1].toLowerCase();
    const types = Object.hasOwn(GUIDE_TYPES, extension) ? GUIDE_TYPES[extension] : [];
    const hasKnownType = file.type && file.type !== 'application/octet-stream';
    if (!types.length || (hasKnownType && !types.includes(file.type))) {
      errors.push(`${file.name}: escolha um ficheiro JPG, PNG ou PDF.`);
    } else if (file.size === 0) {
      errors.push(`${file.name}: o ficheiro está vazio.`);
    } else {
      accepted.push(file);
    }
  }
  return { accepted, errors };
}

// Clipboard files must be read during the paste event. Rewrap their original
// bytes without a canvas, resampling, or any asynchronous clipboard permission.
export function clipboardGuides(data, nextNumber) {
  const files = Array.from(data.files ?? []);
  if (!files.length) {
    for (const item of data.items ?? []) {
      if (item.kind === 'file') files.push(item.getAsFile());
    }
  }
  return files.filter((file) => file?.type.startsWith('image/')).map((file) => {
    const extension = file.type === 'image/png' ? 'png' : GUIDE_TYPES.jpg.includes(file.type) ? 'jpg' : null;
    if (!extension || !file.size) return file; // Normal validation reports unsupported or empty files.
    const number = String(nextNumber()).padStart(3, '0');
    return new File([file], `Guia-${number}.${extension}`, { type: file.type, lastModified: file.lastModified });
  });
}
