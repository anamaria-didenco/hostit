import { useState, useRef, useCallback } from "react";
import Papa from "papaparse";
import * as XLSX from "xlsx";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { X, Upload, FileText, AlertCircle, CheckCircle2, ChevronDown } from "lucide-react";
import { importDateOrder, readImportDate, wrongWayRound, type ImportDate } from "@shared/importDate";
import { DEFAULT_VENUE_TZ } from "@shared/eventDate";
import { importStatusKey, importStatusLabel } from "@shared/importStatus";
import { DEFAULT_STATUSES, type StatusDef } from "@shared/enquiryStatuses";
import { IMPORT_PREVIEW_ROWS, importPreviewCount } from "@/lib/importPreview";

type LeadField = {
  key: string;
  label: string;
  required?: boolean;
};

const LEAD_FIELDS: LeadField[] = [
  { key: "fullName", label: "First & Last Name", required: true },
  { key: "eventTitle", label: "Event Title" },
  { key: "eventDate", label: "Event Date" },
  { key: "occasion", label: "Occasion" },
  { key: "guestCount", label: "Guests" },
  { key: "eventSpace", label: "Event Space" },
  { key: "status", label: "Status" },
  { key: "email", label: "Contact Email Address" },
];

function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[\s_\-\.&]+/g, "");
}

function autoMapColumn(header: string): string {
  const n = normalizeHeader(header);
  const map: Record<string, string> = {
    firstlastname: "fullName", name: "fullName", fullname: "fullName", clientname: "fullName",
    firstname: "fullName", attendeename: "fullName", guestname: "fullName",
    eventtitle: "eventTitle", title: "eventTitle", eventname: "eventTitle", functionname: "eventTitle",
    eventdate: "eventDate", date: "eventDate", functiondate: "eventDate", eventday: "eventDate",
    occasion: "occasion", eventtype: "occasion", type: "occasion", function: "occasion",
    eventkind: "occasion", category: "occasion", packagetype: "occasion",
    guests: "guestCount", guestcount: "guestCount", pax: "guestCount",
    attendees: "guestCount", headcount: "guestCount", numberofguests: "guestCount",
    eventspace: "eventSpace", space: "eventSpace", room: "eventSpace", venue: "eventSpace",
    hall: "eventSpace", area: "eventSpace", location: "eventSpace",
    status: "status", enquirystatus: "status", leadstatus: "status",
    email: "email", emailaddress: "email", contactemail: "email",
    contactemailaddress: "email", emailcontact: "email",
  };
  return map[n] ?? "";
}

type ParsedRow = Record<string, string | number | boolean | null>;

interface Props {
  onClose: () => void;
  onImported: () => void;
  /** The venue's time zone: a date with a time is a time at the venue. */
  timeZone?: string | null;
  /** The venue's statuses, so the file's status names match them. */
  statuses?: readonly StatusDef[];
}

/** The preview's date cell: the date the import will use, or why it can't. */
function DateCell({ d }: { d: ImportDate }) {
  if (d.kind === "none") return <>—</>;
  if (d.kind === "date") return <>{d.label}</>;
  return (
    <span className="text-amber-900">
      {d.kind === "ambiguous"
        ? `"${d.text}" could be ${d.readings[0]} or ${d.readings[1]}: no date`
        : d.fileOrder
          ? `Can't read "${d.text}" (${d.fileOrder === "dmy" ? "month first, unlike the rest of the file" : "day first, unlike the rest of the file"}): no date`
          : `Can't read "${d.text}": no date`}
    </span>
  );
}

function splitFullName(full: string): { firstName: string; lastName?: string } {
  const parts = full.trim().split(/\s+/);
  if (parts.length === 1) return { firstName: parts[0] };
  const firstName = parts[0];
  const lastName = parts.slice(1).join(" ");
  return { firstName, lastName };
}

export default function CsvImportModal({ onClose, onImported, timeZone, statuses = DEFAULT_STATUSES }: Props) {
  const [step, setStep] = useState<"upload" | "map" | "preview" | "done">("upload");
  const [rows, setRows] = useState<ParsedRow[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [dragging, setDragging] = useState(false);
  const [result, setResult] = useState<{ imported: number; events?: number; changed?: number; errors: string[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const bulkCreate = trpc.leads.bulkCreate.useMutation();

  const processRows = useCallback((hdrs: string[], data: ParsedRow[]) => {
    setHeaders(hdrs);
    setRows(data);
    const autoMap: Record<string, string> = {};
    hdrs.forEach(h => {
      const mapped = autoMapColumn(h);
      if (mapped) autoMap[h] = mapped;
    });
    setMapping(autoMap);
    setStep("map");
  }, []);

  const parseFile = useCallback((file: File) => {
    const isExcel = /\.(xlsx|xls)$/i.test(file.name);
    if (isExcel) {
      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const data = new Uint8Array(e.target?.result as ArrayBuffer);
          const workbook = XLSX.read(data, { type: "array" });
          const sheet = workbook.Sheets[workbook.SheetNames[0]];
          const json: ParsedRow[] = XLSX.utils.sheet_to_json(sheet, { defval: "" });
          if (!json.length) { toast.error("Spreadsheet appears to be empty."); return; }
          const hdrs = Object.keys(json[0]);
          processRows(hdrs, json);
        } catch {
          toast.error("Failed to read Excel file.");
        }
      };
      reader.onerror = () => toast.error("Failed to read file.");
      reader.readAsArrayBuffer(file);
    } else {
      Papa.parse<ParsedRow>(file, {
        header: true,
        skipEmptyLines: true,
        complete: (res) => {
          const hdrs = res.meta.fields ?? [];
          processRows(hdrs, res.data as ParsedRow[]);
        },
        error: () => toast.error("Failed to parse CSV file."),
      });
    }
  }, [processRows]);

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) parseFile(file);
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) parseFile(file);
  }

  function getMappedValue(row: ParsedRow, field: string): string {
    const col = Object.entries(mapping).find(([, v]) => v === field)?.[0];
    const val = col ? row[col] : undefined;
    if (val === null || val === undefined) return "";
    return String(val);
  }

  function buildLeads() {
    return rows.map(row => {
      const fullNameRaw = getMappedValue(row, "fullName").trim();
      const { firstName, lastName } = splitFullName(fullNameRaw || "Unknown");
      const guestStr = getMappedValue(row, "guestCount").replace(/[^0-9]/g, "");
      // A status we don't know is sent as it is, so the server can say so on the enquiry.
      const status = importStatusKey(getMappedValue(row, "status"), statuses);
      const eventTitle = getMappedValue(row, "eventTitle").trim();
      const occasion = getMappedValue(row, "occasion").trim();
      const eventSpace = getMappedValue(row, "eventSpace").trim();

      return {
        firstName,
        lastName: lastName || undefined,
        email: getMappedValue(row, "email").trim() || undefined,
        eventType: occasion || eventTitle || undefined,
        eventDate: getMappedValue(row, "eventDate").trim() || undefined,
        guestCount: guestStr ? parseInt(guestStr) : undefined,
        message: eventTitle ? `Event: ${eventTitle}` : undefined,
        // The space goes in the enquiry's space (it used to land in Company).
        spaceName: eventSpace || undefined,
        source: "csv_import",
        status,
      };
    }).filter(r => r.firstName && r.firstName !== "Unknown" || r.email);
  }

  async function handleImport() {
    const leads = buildLeads();
    if (!leads.length) { toast.error("No valid rows to import."); return; }
    try {
      const res = await bulkCreate.mutateAsync(leads);
      setResult(res);
      setStep("done");
      onImported();
    } catch (e: any) {
      toast.error(e?.message ?? "Import failed.");
    }
  }

  const allLeads = buildLeads();
  const previewLeads = allLeads.slice(0, IMPORT_PREVIEW_ROWS);
  const totalValid = allLeads.length;
  // Dates are read as the import will read them (shared/importDate.ts): day
  // first unless the file's rows clearly put the month first.
  const dateRules = { ...importDateOrder(allLeads.map(l => l.eventDate)), timeZone: timeZone || DEFAULT_VENUE_TZ };
  const readDates = allLeads.map(l => readImportDate(l.eventDate, dateRules));
  // The few rows written the other way round from the rest of the file (often
  // typos): listed by name, as they may not be in the first 5 shown.
  const oddRows = allLeads.flatMap((l, i) => {
    const d = readDates[i];
    return d.kind === "unreadable" && d.fileOrder ? [{ name: [l.firstName, l.lastName].filter(Boolean).join(" ") || l.email || "", text: d.text }] : [];
  });
  const unusableDates = readDates.filter(d => (d.kind === "unreadable" && !d.fileOrder) || d.kind === "ambiguous").length;

  const templateCsv =
    "data:text/csv;charset=utf-8," +
    encodeURIComponent(
      "First & Last Name,Event Title,Event Date,Occasion,Guests,Event Space,Status,Contact Email Address\n" +
      "Jane Smith,Smith Wedding,2025-08-15,Wedding,80,The Grand Ballroom,new,jane@example.com\n" +
      "Acme Corp,Annual Gala,2025-09-20,Corporate Dinner,120,Garden Pavilion,contacted,events@acme.co.nz"
    );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Import Enquiries from CSV</h2>
            <p className="text-sm text-gray-500 mt-0.5">
              {step === "upload" && "Upload a CSV, XLS or XLSX file"}
              {step === "map" && `${rows.length} rows found — map your columns below`}
              {step === "preview" && `Preview ${totalValid} valid ${totalValid === 1 ? "row" : "rows"} before importing`}
              {step === "done" && "Import complete"}
            </p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 p-1 rounded-lg">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto flex-1 px-6 py-5">
          {/* ── Step 1: Upload ── */}
          {step === "upload" && (
            <div
              onDragOver={e => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              onClick={() => fileRef.current?.click()}
              className={`border-2 border-dashed rounded-xl p-12 text-center cursor-pointer transition ${
                dragging ? "border-[#8D957E] bg-[#8D957E]/5" : "border-gray-200 hover:border-gray-300 hover:bg-gray-50"
              }`}
            >
              <Upload className="w-10 h-10 text-gray-300 mx-auto mb-3" />
              <p className="font-medium text-gray-700 mb-1">Drop your file here</p>
              <p className="text-sm text-gray-400">or click to browse</p>
              <p className="text-xs text-gray-300 mt-1">CSV, XLS or XLSX — exported from any platform</p>
              <input ref={fileRef} type="file" accept=".csv,.xls,.xlsx,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={handleFileChange} />
            </div>
          )}

          {/* ── Step 2: Column Mapping ── */}
          {step === "map" && (
            <div className="space-y-4">
              <div className="bg-amber-50 border border-amber-100 rounded-xl px-4 py-3 flex gap-2 text-sm text-amber-800">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>Map each column from your file to the correct VenueFlowHQ field. Unmapped columns will be skipped.</span>
              </div>
              <div className="space-y-2">
                {headers.map(header => (
                  <div key={header} className="flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                        <FileText className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                        <span className="text-sm font-medium text-gray-700 truncate">{header}</span>
                        {rows[0]?.[header] && (
                          <span className="text-xs text-gray-400 truncate ml-1">e.g. "{rows[0][header]}"</span>
                        )}
                      </div>
                    </div>
                    <ChevronDown className="w-4 h-4 text-gray-400 shrink-0" />
                    <div className="flex-1 min-w-0 relative">
                      <select
                        value={mapping[header] ?? ""}
                        onChange={e => setMapping(m => ({ ...m, [header]: e.target.value }))}
                        className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2 bg-white appearance-none focus:outline-none focus:ring-2 focus:ring-[#8D957E]/40 focus:border-[#8D957E]"
                      >
                        <option value="">— Skip this column —</option>
                        {LEAD_FIELDS.map(f => (
                          <option key={f.key} value={f.key}>{f.label}{f.required ? " *" : ""}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── Step 3: Preview ── */}
          {step === "preview" && (
            <div className="space-y-4">
              <div className="bg-blue-50 border border-blue-100 rounded-xl px-4 py-3 text-sm text-blue-800 space-y-1">
                {(() => { const c = importPreviewCount(totalValid); return <p>{c.lead}{c.count != null && <> <strong>{c.count}</strong> {c.rest}</>}</p>; })()}
                <p>A row marked Confirmed becomes an event (and blocks its date) when its space is one of your spaces, it has a date and that date is free. Otherwise it comes in as Negotiating, with a note on the enquiry saying what to fix, and no automatic follow-up emails go to that client. A row on hold comes in as Negotiating the same way, with a note to place the hold.</p>
                <p>{dateRules.order === "mdy"
                  ? "This file puts the month first (like 12/25/2027), so 3/4/2027 is read as 4 March 2027."
                  : "Dates are read day first, so 3/4/2027 is 3 April 2027."} Check the Event Date column below.</p>
                <p>No automatic follow-up email goes to a client whose event date has already passed.</p>
              </div>
              {unusableDates > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-sm text-amber-900 flex gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    {dateRules.mixed
                      ? `${unusableDates} ${unusableDates === 1 ? "date" : "dates"} can't be used: either unreadable, or this file writes dates both ways round (like 25/12/2027 and 12/25/2027), so 3/4/2027 could be two different days.`
                      : `${unusableDates} ${unusableDates === 1 ? "date" : "dates"} couldn't be read.`}
                    {" "}{unusableDates === 1 ? "That row comes" : "Those rows come"} in with no date and a note quoting what the file had, and never as a confirmed event. As {unusableDates === 1 ? "it" : "they"} may be past events, automatic follow-up emails are stopped for {unusableDates === 1 ? "it" : "them"} if {unusableDates === 1 ? "it's" : "they're"} Contacted, Proposal Sent or Negotiating. Fix the file and import again if you'd rather.
                  </span>
                </div>
              )}
              {oddRows.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-sm text-amber-900 flex gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-1">
                    <p>
                      {oddRows.length === 1 ? "1 row writes its date" : `${oddRows.length} rows write their dates`} the other way round from the rest of this file
                      {" "}({wrongWayRound(dateRules.order).replace(/^it only works/, oddRows.length === 1 ? "it only works" : "they only work")}).
                      {" "}{oddRows.length === 1 ? "It comes" : "They come"} in with no date and a note quoting what the file had, and no automatic follow-up emails if Contacted, Proposal Sent or Negotiating. Check {oddRows.length === 1 ? "it" : "them"}:
                    </p>
                    <ul className="list-disc pl-5">
                      {oddRows.slice(0, 10).map((r, i) => <li key={i}>{r.name}: "{r.text}"</li>)}
                      {oddRows.length > 10 && <li>…and {oddRows.length - 10} more</li>}
                    </ul>
                  </div>
                </div>
              )}
              <div className="overflow-x-auto rounded-xl border border-gray-100">
                <table className="w-full text-xs">
                  <thead className="bg-gray-50 text-gray-500 font-medium">
                    <tr>
                      <th className="px-3 py-2 text-left">Name</th>
                      <th className="px-3 py-2 text-left">Email</th>
                      <th className="px-3 py-2 text-left">Occasion</th>
                      <th className="px-3 py-2 text-left">Event Date</th>
                      <th className="px-3 py-2 text-left">Guests</th>
                      <th className="px-3 py-2 text-left">Space</th>
                      <th className="px-3 py-2 text-left">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {previewLeads.map((r, i) => (
                      <tr key={i} className="hover:bg-gray-50/50">
                        <td className="px-3 py-2 font-medium text-gray-900">{r.firstName} {r.lastName}</td>
                        <td className="px-3 py-2 text-gray-500">{r.email || "—"}</td>
                        <td className="px-3 py-2 text-gray-500">{r.eventType || "—"}</td>
                        <td className="px-3 py-2 text-gray-500"><DateCell d={readDates[i]} /></td>
                        <td className="px-3 py-2 text-gray-500">{r.guestCount ?? "—"}</td>
                        <td className="px-3 py-2 text-gray-500">{r.spaceName || "—"}</td>
                        <td className="px-3 py-2">
                          <span className="bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded text-xs">{importStatusLabel(r.status, statuses)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ── Step 4: Done ── */}
          {step === "done" && result && (
            <div className="text-center py-6">
              <CheckCircle2 className="w-14 h-14 text-[#8D957E] mx-auto mb-4" />
              <h3 className="text-xl font-bold text-gray-900 mb-1">{result.imported} enquiries imported</h3>
              <p className="text-gray-500 text-sm mb-4">They are now visible in your Enquiries dashboard.</p>
              {(result.events ?? 0) > 0 && (
                <p className="text-gray-700 text-sm mb-2">{result.events} confirmed {result.events === 1 ? "event was" : "events were"} created, with {result.events === 1 ? "its date" : "their dates"} blocked.</p>
              )}
              {(result.changed ?? 0) > 0 && (
                <p className="text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-sm text-left">
                  {result.changed} {result.changed === 1 ? "row" : "rows"} came in differently from the file (for example, marked Confirmed but with no space or date, a date that's taken, or a date that couldn't be read). Each one has a note on the enquiry saying what to fix.
                </p>
              )}
              {result.errors.length > 0 && (
                <div className="text-left bg-red-50 border border-red-100 rounded-xl px-4 py-3 mt-4">
                  <p className="text-sm font-medium text-red-700 mb-2">{result.errors.length} rows had errors:</p>
                  <ul className="text-xs text-red-600 space-y-1">
                    {result.errors.slice(0, 10).map((e, i) => <li key={i}>{e}</li>)}
                    {result.errors.length > 10 && <li>…and {result.errors.length - 10} more</li>}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-gray-100 flex items-center justify-between gap-3">
          {step === "upload" && (
            <>
              <button onClick={onClose} className="text-sm text-gray-500 hover:text-gray-700">Cancel</button>
              <a
                href={templateCsv}
                download="venueflow-import-template.csv"
                className="text-sm text-[#8D957E] hover:underline"
              >
                Download template
              </a>
            </>
          )}

          {step === "map" && (
            <>
              <button onClick={() => setStep("upload")} className="text-sm text-gray-500 hover:text-gray-700">Back</button>
              <button
                onClick={() => setStep("preview")}
                disabled={!Object.values(mapping).some(v => v === "fullName" || v === "email")}
                className="bg-[#8D957E] text-white text-sm font-semibold px-5 py-2 rounded-lg hover:bg-[#7a8269] disabled:opacity-40 disabled:cursor-not-allowed transition"
              >
                Preview import ({rows.length} rows)
              </button>
            </>
          )}

          {step === "preview" && (
            <>
              <button onClick={() => setStep("map")} className="text-sm text-gray-500 hover:text-gray-700">Back</button>
              <button
                onClick={handleImport}
                disabled={bulkCreate.isPending || totalValid === 0}
                className="bg-[#8D957E] text-white text-sm font-semibold px-5 py-2 rounded-lg hover:bg-[#7a8269] disabled:opacity-40 disabled:cursor-not-allowed transition"
              >
                {bulkCreate.isPending ? "Importing…" : `Import ${totalValid} enquiries`}
              </button>
            </>
          )}

          {step === "done" && (
            <button onClick={onClose} className="ml-auto bg-[#8D957E] text-white text-sm font-semibold px-5 py-2 rounded-lg hover:bg-[#7a8269] transition">
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
