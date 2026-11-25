// Test bundle: exposes the exporter's modules on the page so they can be driven over CDP.
import { Client } from '../src/api.js';
import { scanAccount, sizeChats } from '../src/scan.js';
import { defaultSelection, emptySelection, summarize, summaryText } from '../src/selection.js';
import { Exporter } from '../src/export.js';
import { ZipWriter, BlobSink, StreamSink } from '../src/zip.js';

globalThis.__CE = { Client, scanAccount, sizeChats, defaultSelection, emptySelection, summarize, summaryText, Exporter, ZipWriter, BlobSink, StreamSink };
