// Todas las fechas de facturas son días de Argentina guardados como medianoche UTC.
// Una fecha a medianoche UTC ya es un día elegido; con hora es un instante, y vale el día que era en Argentina.
export function toArgentineDay(dateToConvert) {
  const date = new Date(dateToConvert);
  if (!dateToConvert || Number.isNaN(date.getTime()) || date.getTime() % 86400000 === 0) return dateToConvert;
  // El formato sueco es yyyy-MM-dd
  return new Date(date.toLocaleDateString('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' }));
}

export function getArgentineHour(date) {
  return Number(new Date(date).toLocaleString('en-US', { hour: '2-digit', hourCycle: 'h23', timeZone: 'America/Argentina/Buenos_Aires' }));
}

export function convertDateToAAAAMMDD(dateToConvert) {
    const date = new Date(dateToConvert);
    const anio = date.getUTCFullYear();
    const mes = (date.getUTCMonth() + 1).toString().padStart(2, '0');
    const dia = date.getUTCDate().toString().padStart(2, '0');
    return `${anio}${mes}${dia}`;
  }


export function convertDateToDDMMAAAASeparated(dateToConvert) {
  const date = new Date(dateToConvert);
  const dia = date.getUTCDate().toString().padStart(2, '0');
  const mes = (date.getUTCMonth() + 1).toString().padStart(2, '0');
  return `${dia}/${mes}/${date.getUTCFullYear()}`;
}

export function parseStringResponse(inputText){
  let text = inputText.replace(/Ã¡/g, 'á')
             .replace(/Ã©/g, 'é')
             .replace(/Ã­/g, 'í')
             .replace(/Ã³/g, 'ó')
             .replace(/Ãº/g, 'ú')
             .replace(/Ã±/g, 'ñ')
             .replace(/Ã³n/g, 'ón')
             .replace(/Ã³s/g, 'ós')
             .replace(/Ã³n/g, 'ón')
             .replace(/Ã©n/g, 'én')
             .replace(/Ã¡n/g, 'án')
             .replace(/Ãºn/g, 'ún')
             .replace(/Ã­a/g, 'ía')
             .replace(/Ã¼/g, 'ü');

  return text
}