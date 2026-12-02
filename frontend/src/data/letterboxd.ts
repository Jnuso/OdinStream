import { Uint8ArrayReader, ZipReader } from "@zip.js/zip.js";
import Papa from "papaparse";

export const MAX_IMPORT_ROWS = 3000;
const MAX_ZIP_BYTES = 20 * 1024 * 1024;
export const MAX_IMPORT_CSV_BYTES = 4 * 1024 * 1024;
const sources = { "watched.csv": "watched", "watchlist.csv": "watchlist" } as const;
type SourceFile = keyof typeof sources;
export type MovieStatus = typeof sources[SourceFile];
export type SourceMovie = { name: string; year: string; status: MovieStatus; tmdbId?: number };
export type SkippedMovie = SourceMovie & { reason: string };

function sourceFile(filename: string): filename is SourceFile {
  return Object.hasOwn(sources, filename);
}

async function readArchive(file: File): Promise<Map<SourceFile, string>> {
  if (file.size > MAX_ZIP_BYTES) throw new Error("The ZIP is larger than 20 MB. Try the two CSV files directly.");
  const csvs = new Map<SourceFile, string>();
  const zip = new ZipReader(new Uint8ArrayReader(new Uint8Array(await file.arrayBuffer())), {
    useWebWorkers: false,
    checkSignature: true,
  });
  try {
    for await (const entry of zip.getEntriesGenerator()) {
      const name = entry.filename.toLowerCase();
      if (entry.directory || !sourceFile(name)) continue;
      if (csvs.has(name)) throw new Error(`The ZIP contains more than one ${name}.`);
      if (entry.uncompressedSize > MAX_IMPORT_CSV_BYTES) throw new Error(`${name} is larger than 4 MB.`);

      const decoder = new TextDecoder();
      const chunks: string[] = [];
      let bytes = 0;
      const output = new WritableStream<Uint8Array>({ write(chunk) {
        bytes += chunk.byteLength;
        if (bytes > MAX_IMPORT_CSV_BYTES) throw new Error(`${name} is larger than 4 MB.`);
        chunks.push(decoder.decode(chunk, { stream: true }));
      } });
      await entry.getData(output);
      chunks.push(decoder.decode());
      csvs.set(name, chunks.join(""));
    }
  } finally {
    await zip.close();
  }
  return csvs;
}

async function readFiles(files: File[]): Promise<Map<SourceFile, string>> {
  if (files.length === 1 && files[0].name.toLowerCase().endsWith(".zip")) return readArchive(files[0]);
  const csvs = new Map<SourceFile, string>();
  for (const file of files) {
    const name = file.name.toLowerCase();
    if (!sourceFile(name)) throw new Error("Choose a Letterboxd ZIP or the watched.csv and watchlist.csv files from it.");
    if (csvs.has(name)) throw new Error(`Choose only one ${name}.`);
    if (file.size > MAX_IMPORT_CSV_BYTES) throw new Error(`${name} is larger than 4 MB.`);
    csvs.set(name, await file.text());
  }
  return csvs;
}

export async function readLetterboxd(files: File[]): Promise<SourceMovie[]> {
  const csvs = await readFiles(files);
  if (!csvs.size) throw new Error("Choose an export containing watched.csv or watchlist.csv.");
  const movies = new Map<string, SourceMovie>();
  let rowsRead = 0;

  // Read watched first so a film listed in both files keeps that status.
  for (const filename of ["watched.csv", "watchlist.csv"] as const) {
    const csv = csvs.get(filename);
    if (!csv?.trim()) continue;
    const { data, errors } = Papa.parse<string[]>(csv, {
      delimiter: ",", skipEmptyLines: "greedy", preview: MAX_IMPORT_ROWS + 2,
    });
    const [header, ...rows] = data;
    const columns = header?.map(value => value.trim().toLowerCase()) ?? [];
    const nameIndex = columns.indexOf("name");
    const yearIndex = columns.indexOf("year");
    const uriIndex = columns.indexOf("letterboxd uri");
    if (nameIndex < 0 || yearIndex < 0 || new Set(columns).size !== columns.length) {
      throw new Error(`${filename} must have Name and Year columns.`);
    }
    rowsRead += rows.length;
    if (rowsRead > MAX_IMPORT_ROWS) {
      throw new Error(`Import up to ${MAX_IMPORT_ROWS.toLocaleString()} rows at a time. Split larger exports into smaller CSV files.`);
    }
    if (errors.length || rows.some(row => row.length !== columns.length)) {
      throw new Error(`${filename} contains an invalid CSV row. Try exporting it again.`);
    }
    for (const row of rows) {
      const name = row[nameIndex].trim();
      const year = row[yearIndex].trim();
      const uri = row[uriIndex]?.trim();
      const key = uri || JSON.stringify([name.normalize("NFC").toLowerCase(), year]);
      if (!movies.has(key)) movies.set(key, { name, year, status: sources[filename] });
    }
  }
  if (!movies.size) throw new Error("There are no films in the selected files.");
  return [...movies.values()];
}

export function skippedMoviesCsv(movies: SkippedMovie[]): string {
  return Papa.unparse(movies.map(({ name, year, status, reason }) => ({
    Name: name, Year: year, Status: status, Reason: reason,
  })), { escapeFormulae: true });
}
