// Multer reads file names as latin1, which garbles every non-English character. Browsers send UTF-8, so a garbled
// name no longer matches the receipt list sent with it and the file would land on the wrong expense line.
export const decodeFileName = (name) => {
  if (![...name].every(character => character.charCodeAt(0) <= 0xff)) return name; // already decoded
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('\ufffd') ? name : decoded;
};
