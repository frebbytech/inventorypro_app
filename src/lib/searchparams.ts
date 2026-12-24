import {
  createLoader,
  createSearchParamsCache,
  createSerializer,
  parseAsInteger,
  parseAsString,
  parseAsJson,
  createParser,
} from "nuqs/server";
import { z } from "zod";

// JSON turns dates into text, so this turns them back.
export const dateRangeSchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export type dateRangeType = z.infer<typeof dateRangeSchema>;
export const stockFilterSchema = z.enum(["all", "in_stock", "low_stock"]);

export type StockFilterValue = z.infer<typeof stockFilterSchema>;

const parseAsStockFilter = createParser<StockFilterValue>({
  parse: (value) => {
    const result = stockFilterSchema.safeParse(value);
    return result.success ? result.data : null;
  },
  serialize: (value) => value,
});

export const searchParams = {
  page: parseAsInteger.withDefault(1),
  limit: parseAsInteger.withDefault(10),
  q: parseAsString,
  role: parseAsString,
  categories: parseAsString,
  view: parseAsString.withDefault("table"),

  date: parseAsJson<dateRangeType>((value) => {
    const range = dateRangeSchema.safeParse(value);
    return range.success ? range.data : null;
  }).withDefault({
    from: undefined,
    to: undefined,
  }),
  stock: parseAsStockFilter.withDefault("all"),
  sortBy: parseAsString.withDefault(""),
  sortOrder: parseAsString.withDefault("asc"),
};

export const searchParamsCache = createSearchParamsCache(searchParams);
/** For server code that gets the query string itself, not through a page. */
export const loadSearchParams = createLoader(searchParams);
export const serialize = createSerializer(searchParams);
