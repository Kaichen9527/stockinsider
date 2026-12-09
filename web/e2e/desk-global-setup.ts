import { writeDeskFixture } from '../src/lib/desk/page/fixtures.test-fixture';
import { DESK_E2E_DATA_DIR } from '../playwright.desk.config';

/** Fresh invented desk data for every run (the page reads it per request). */
export default function globalSetup() {
  writeDeskFixture(DESK_E2E_DATA_DIR);
}
