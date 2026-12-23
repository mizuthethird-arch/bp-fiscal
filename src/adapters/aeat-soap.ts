import { aeatDate } from '../domain/dates.js';
import { euros } from '../domain/money.js';
import type { VatLine } from '../domain/vat.js';
import type { AeatAnswer, AeatClient, AeatRecord } from '../ports/aeat.js';

export interface SoapSettings {
  url: string;
  issuerNif: string;
  issuerName: string;
  fetcher?: typeof fetch;
}

const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function tag(xml: string, name: string): string | null {
  const match = new RegExp(`<(?:[A-Za-z0-9]+:)?${name}>([^<]*)</(?:[A-Za-z0-9]+:)?${name}>`).exec(xml);
  return match?.[1] ?? null;
}

const vatDetail = (line: VatLine): string =>
  `<sf:DetalleDesglose><sf:Impuesto>01</sf:Impuesto><sf:ClaveRegimen>01</sf:ClaveRegimen><sf:CalificacionOperacion>S1</sf:CalificacionOperacion><sf:TipoImpositivo>${euros(line.vat_rate_bp)}</sf:TipoImpositivo><sf:BaseImponibleOimporteNoSujeto>${euros(line.base_cents)}</sf:BaseImponibleOimporteNoSujeto><sf:CuotaRepercutida>${euros(line.vat_cents)}</sf:CuotaRepercutida></sf:DetalleDesglose>`;

/** The SOAP envelope of one RegistroAlta, chained to the previous record. */
export function buildEnvelope(settings: Pick<SoapSettings, 'issuerNif' | 'issuerName'>, record: AeatRecord): string {
  const chain =
    record.previousHash === null
      ? '<sf:PrimerRegistro>S</sf:PrimerRegistro>'
      : `<sf:RegistroAnterior><sf:Huella>${record.previousHash}</sf:Huella></sf:RegistroAnterior>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:sf="https://www2.agenciatributaria.gob.es/static_files/common/internet/dep/aplicaciones/es/aeat/tike/cont/ws/SuministroInformacion.xsd">
<soapenv:Body>
<sf:RegFactuSistemaFacturacion>
<sf:Cabecera><sf:ObligadoEmision><sf:NombreRazon>${escapeXml(settings.issuerName)}</sf:NombreRazon><sf:NIF>${escapeXml(settings.issuerNif)}</sf:NIF></sf:ObligadoEmision></sf:Cabecera>
<sf:RegistroFactura><sf:RegistroAlta>
<sf:IDFactura><sf:IDEmisorFactura>${escapeXml(settings.issuerNif)}</sf:IDEmisorFactura><sf:NumSerieFactura>${record.series}-${String(record.number)}</sf:NumSerieFactura><sf:FechaExpedicionFactura>${aeatDate(record.date)}</sf:FechaExpedicionFactura></sf:IDFactura>
<sf:TipoFactura>${record.type}</sf:TipoFactura>
<sf:Desglose>${record.vatLines.map(vatDetail).join('')}</sf:Desglose>
<sf:CuotaTotal>${euros(record.vatCents)}</sf:CuotaTotal>
<sf:ImporteTotal>${euros(record.totalCents)}</sf:ImporteTotal>
<sf:Encadenamiento>${chain}</sf:Encadenamiento>
<sf:FechaHoraHusoGenRegistro>${record.generatedAt}</sf:FechaHoraHusoGenRegistro>
<sf:TipoHuella>01</sf:TipoHuella>
<sf:Huella>${record.hash}</sf:Huella>
</sf:RegistroAlta></sf:RegistroFactura>
</sf:RegFactuSistemaFacturacion>
</soapenv:Body>
</soapenv:Envelope>`;
}

/** Reads the answer of the AEAT: Correcto and AceptadoConErrores are accepted, Incorrecto is rejected with its error text. */
export function parseAnswer(xml: string): AeatAnswer {
  if (xml.includes('Fault>')) throw new Error(tag(xml, 'faultstring') ?? 'SOAP fault');
  const state = tag(xml, 'EstadoRegistro');
  if (state === null) throw new Error('The answer of the AEAT has no EstadoRegistro');
  return { accepted: state !== 'Incorrecto', message: tag(xml, 'DescripcionErrorRegistro') };
}

/** An AEAT client that posts the SOAP envelope to the given URL (the wiremock mock in development). */
export function createSoapAeatClient(settings: SoapSettings): AeatClient {
  const fetcher = settings.fetcher ?? fetch;
  return {
    async submit(record) {
      const response = await fetcher(settings.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '' },
        body: buildEnvelope(settings, record),
        signal: AbortSignal.timeout(10_000),
      });
      return parseAnswer(await response.text());
    },
  };
}
