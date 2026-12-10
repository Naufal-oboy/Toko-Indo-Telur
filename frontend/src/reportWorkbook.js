import writeExcelFile from 'write-excel-file/browser'

const rupiah = '"Rp" #,##0'
const band = { backgroundColor: '#165C59', textColor: '#FFFFFF', fontWeight: 'bold', alignVertical: 'center' }

export function createReportWorkbook({ title, scope, headers, rows, amountColumn, dateColumn }, exportedOn) {
  const columns = headers.map((header, index) => {
    if (index === amountColumn) return { width: 28 }
    const width = rows.reduce((max, row) => {
      const lines = String(row[index] ?? '').split(/\r\n|[\r\n]/)
      return lines.reduce((size, line) => Math.max(size, line.length), max)
    }, header.length)
    return { width: Math.min(52, Math.max(14, Math.ceil(width * 1.15) + 4)) }
  })
  const fullWidth = (cell) => [{ ...cell, columnSpan: headers.length }, ...Array(headers.length - 1).fill(null)]
  const data = [
    fullWidth({ ...band, value: title, fontSize: 16, height: 34 }),
    fullWidth({ value: [scope, 'Diekspor ' + exportedOn, rows.length + ' entri'].filter(Boolean).join('   ·   '),
      height: 25, alignVertical: 'center', textColor: '#355754', backgroundColor: '#E2F0EC' }),
    headers.map((value) => ({ ...band, value, height: 26 })),
  ]
  let total = 0
  rows.forEach((row, rowIndex) => {
    total += Math.round(row[amountColumn] * 100)
    const style = { alignVertical: 'center', backgroundColor: rowIndex % 2 ? '#EFF6F4' : '#FFFFFF' }
    const cells = row.map((value, index) => {
      if (index === amountColumn) return { ...style, value, type: Number, format: Number.isInteger(value) ? rupiah : rupiah + '.00' }
      if (index === dateColumn) return { ...style, value: new Date(value + 'T00:00:00Z'), type: Date, format: 'dd/mm/yyyy' }
      return { ...style, value: String(value ?? ''), type: String, wrap: true }
    })
    // Leave the row height automatic so Excel can expand wrapped text at the actual font width.
    data.push(cells)
  })
  const amount = total / 100
  data.push(headers.map((_, index) => index === amountColumn
    ? { ...band, value: amount, type: Number, format: Number.isInteger(amount) ? rupiah : rupiah + '.00' }
    : { ...band, value: index === 0 ? 'Total' : '', height: 26 }))
  return writeExcelFile(data, { sheet: title, columns, stickyRowsCount: 3, showGridLines: false }).toBlob()
}
