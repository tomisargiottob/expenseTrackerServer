// Importes tal como se informan a AFIP. El PDF usa los mismos
const vatCodes = {
  0: 3,
  10.5: 4,
  21: 5,
  27: 6,
  5: 8,
  2.5: 9
}

// Alícuota de cada código: { 5: 21, ... }
export const vatRates = Object.fromEntries(Object.entries(vatCodes).map(([rate, id]) => [id, Number(rate)]))

export function roundDecimals(number) {
  return +Math.round(+number * 100) /100
}

function sumObjectsById(objects) {
  const result = {};

  objects.forEach(obj => {
    const { Id, BaseImp, Importe } = obj;
    if (!result[Id]) {
      result[Id] = { Id, BaseImp: +BaseImp, Importe: +Importe };
    } else {
      result[Id].BaseImp += +BaseImp;
      result[Id].Importe += +Importe;
    }
  });

  const summedObjects = Object.values(result);

  return summedObjects.map((ivaValue) =>({
    Id: ivaValue.Id,
    BaseImp: roundDecimals(ivaValue.BaseImp),
    Importe: roundDecimals(ivaValue.Importe),
  }))
}

export function getVatTypes(vatTotals, cuit) {
  let totalIva = 0
  let totalAmount = 0
  let excentAmount = 0
  let notTaxedAmount = 0
  let vats = vatTotals.reduce((vatData, {units, unitValue, iva}) => {
    const total = units * unitValue
    if (iva.toString().toLowerCase() === 'exento') {
      excentAmount += total
      return vatData
    }
    if (iva.toString().toLowerCase() === 'no gravado') {
      notTaxedAmount += total
      return vatData
    }
    const vatType = (iva ?? cuit.vat) / 100
    const ivaImport = ((total / (1+vatType)) * vatType).toFixed(2)
    const netAmount = (total / (1+vatType)).toFixed(2)
    totalIva += +ivaImport
    totalAmount += +netAmount
    vatData.push({
      'Id' 		: vatCodes[iva ?? cuit.vat], // Id del tipo de IVA (ver tipos disponibles) 
      'BaseImp' 	: +netAmount, // Base imponible
      'Importe' 	: +ivaImport // Importe 
    })
    return vatData
  },[])

  vats = sumObjectsById(vats)
  return {
    excentAmount,
    notTaxedAmount,
    totalIva: roundDecimals(totalIva),
    totalAmount: roundDecimals(totalAmount),
    vats,
  }
}
