// As imagens são incorporadas aos arquivos, sem links autenticados ou externos.
async function photo(src) {
  const url = new URL(src, location.href);
  if (url.origin !== location.origin && !/^data:image\/(jpeg|png|webp);/i.test(src))
    throw Error('Origem de foto inválida.');
  const image = new Image();
  image.src = src;
  try {
    await image.decode();
  } catch {
    throw Error('Uma foto não carregou. Desmarque-a ou tente novamente.');
  }
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 960 / image.width, 750 / image.height);
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  const ratio = Math.min(420 / canvas.width, 300 / canvas.height);
  return {
    data: canvas.toDataURL('image/jpeg', 0.8),
    width: Math.round(canvas.width * ratio),
    height: Math.round(canvas.height * ratio),
  };
}

export async function pdfFile(report) {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ format: 'a4', compress: true });
  let y;
  function start() {
    pdf.setFillColor(15, 35, 61).rect(0, 0, 210, 17, 'F');
    pdf.setFont('helvetica', 'bold').setFontSize(10).setTextColor(255);
    pdf.text(report.header, 15, 10, { maxWidth: 178 });
    y = 26;
  }
  function space(h) {
    if (y + h > 278) {
      pdf.addPage();
      start();
    }
  }
  function line(text, size = 10, bold = false) {
    if (!text) return;
    pdf.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(size);
    for (const part of pdf.splitTextToSize(String(text), 177)) {
      space(size * 0.49);
      pdf
        .setFont('helvetica', bold ? 'bold' : 'normal')
        .setFontSize(size)
        .setTextColor(26, 49, 75);
      pdf.text(part, 16, y);
      y += size * 0.49;
    }
    y += 2;
  }
  start();
  line(report.title, 18, true);
  line(report.subtitle);
  report.metrics.forEach((m) => line(m, 11, true));
  if (report.groups.length) line(report.groupTitle, 11, true);
  for (const [label, count] of report.groups) {
    space(15);
    line(label + '  ·  ' + count, 9, true);
    space(7);
    pdf.setFillColor(228, 235, 242).rect(16, y - 2, 177, 2, 'F');
    pdf.setFillColor(15, 125, 128).rect(16, y - 2, (177 * count) / report.groups[0][1], 2, 'F');
    y += 6;
  }
  for (const item of report.items) {
    space(22);
    pdf.setDrawColor(190, 206, 220).line(16, y, 193, y);
    y += 6;
    line(item.heading, 9);
    line(item.title, 11, true);
    line(item.note);
    for (const src of item.images) {
      const { data, width, height } = await photo(src);
      if (y + height / 3 + 4 > 278) {
        pdf.addPage();
        start();
        line(item.title, 10, true);
      }
      pdf.addImage(data, 'JPEG', 16, y, width / 3, height / 3);
      y += height / 3 + 4;
    }
    y += 3;
  }
  const pages = pdf.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    pdf.setPage(i).setFont('helvetica', 'normal').setFontSize(9).setTextColor(73, 96, 118);
    pdf.text(report.footer, 16, 286, { maxWidth: 145 });
    pdf.text(i + ' / ' + pages, 193, 286, { align: 'right' });
  }
  return pdf.output('blob');
}

export async function wordFile(report) {
  const { Document, Packer, Paragraph, ImageRun, Header, Footer, HeadingLevel } = await import('docx');
  const children = [];
  const add = (text, heading) => {
    if (text) children.push(new Paragraph({ text, heading, spacing: { after: 120 } }));
  };
  add(report.title, HeadingLevel.TITLE);
  add(report.subtitle);
  report.metrics.forEach((m) => add(m));
  if (report.groups.length) add(report.groupTitle, HeadingLevel.HEADING_2);
  for (const [label, n] of report.groups)
    add(label + ' · ' + n + '   ' + '■'.repeat(Math.ceil((n * 15) / report.groups[0][1])));
  for (const item of report.items) {
    add(item.heading, HeadingLevel.HEADING_2);
    add(item.title);
    add(item.note);
    for (const src of item.images) {
      const { data, width, height } = await photo(src);
      children.push(
        new Paragraph({ children: [new ImageRun({ type: 'jpg', data, transformation: { width, height } })] }),
      );
    }
  }
  return Packer.toBlob(
    new Document({
      sections: [
        {
          children,
          headers: { default: new Header({ children: [new Paragraph(report.header)] }) },
          footers: { default: new Footer({ children: [new Paragraph(report.footer)] }) },
        },
      ],
    }),
  );
}

export async function excelFile(report) {
  const { default: writeExcel } = await import('write-excel-file/universal');
  const rows = [],
    images = [];
  function heading(value) {
    rows.push([
      {
        value,
        columnSpan: 3,
        wrap: true,
        fontWeight: 'bold',
        color: '#FFFFFF',
        backgroundColor: '#102942',
        height: 30,
      },
      null,
      null,
    ]);
  }
  heading(report.header + ' · ' + report.title);
  heading(report.subtitle);
  report.metrics.forEach((value) => rows.push([{ value, columnSpan: 3 }, null, null]));
  if (report.groups.length) heading(report.groupTitle);
  for (const [label, n] of report.groups)
    rows.push([
      { value: label },
      { value: n },
      { value: '■'.repeat(Math.ceil((n * 20) / report.groups[0][1])) },
    ]);
  if (report.items.length)
    rows.push(
      ['Data · obra · origem · situação', 'Registro', 'Detalhes'].map((value) => ({
        value,
        fontWeight: 'bold',
      })),
    );
  for (const item of report.items) {
    rows.push([item.heading, item.title, item.note].map((value) => ({ value: value || '', wrap: true })));
    for (const src of item.images) {
      const { data, width, height } = await photo(src);
      const content = Uint8Array.from(atob(data.split(',')[1]), (c) => c.charCodeAt(0)).buffer;
      rows.push([{ value: 'Foto', height: height * 0.8 }]);
      images.push({
        content,
        contentType: 'image/jpeg',
        width,
        height,
        dpi: 96,
        anchor: { row: rows.length, column: 2 },
      });
    }
  }
  heading(report.footer);
  return writeExcel(rows, { columns: [{ width: 46 }, { width: 43 }, { width: 66 }], images }).toBlob();
}
