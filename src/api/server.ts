// Starts the review API over the store written by `npm run process-samples`.
import { loadDotEnv, loadSettings } from "../config/env.js";
import { CsvReportingRepository } from "../reporting/reportingRepo.js";
import { ReviewService } from "../service/reviewService.js";
import { openDb } from "../store/db.js";
import { QuoteStore } from "../store/quoteStore.js";
import { buildApp } from "./app.js";

loadDotEnv();
const settings = loadSettings();
const reporting = await CsvReportingRepository.load(settings.reportingDir);
const store = new QuoteStore(openDb(settings.dbPath));
// Decisions are stamped with the real time; routing used the simulated NOW at ingestion.
const review = new ReviewService(store, reporting, () => new Date());
const app = buildApp({ store, review, directory: reporting, logger: true });

await app.listen({ port: settings.port, host: "127.0.0.1" });
