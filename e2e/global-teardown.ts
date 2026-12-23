import { cleanupE2EDatabaseFiles } from "./database-files";

export default async function globalTeardown() {
  cleanupE2EDatabaseFiles();
}
