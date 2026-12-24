import { useState } from "react";
import { useSearchParams } from "next/navigation";
import type { Column } from "@tanstack/react-table";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { getExportRows } from "@/actions/lists";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { exportToCsv, exportToExcel, exportToPDF } from "@/config/data-export";
import type { ListName } from "@/lib/lists";
import { useSettings } from "@/providers/SettingsProvider";
import { extractPDFColumnsFromTable } from "./data-table";

type ExportDataProps<TData> = {
  list: ListName;
  title?: string;
  columns: Column<TData, any>[];
};

type FileType = "Excel" | "CSV" | "PDF";

export default function DataExport<TData>({ list, title, columns }: ExportDataProps<TData>) {
  const { settings } = useSettings();
  const searchParams = useSearchParams();
  const [isLoading, setIsLoading] = useState(false);
  const fileName = title || list;

  /** The page has only the rows that it shows, so get all rows that match its filters. */
  const loadRows = async (): Promise<TData[]> => {
    const rows: object[] = [];
    for (;;) {
      const batch = await getExportRows(list, searchParams.toString(), rows.length);
      if (batch.length === 0) return rows as TData[];
      rows.push(...batch);
    }
  };

  const save = async (type: FileType) => {
    setIsLoading(true);
    try {
      const data = await loadRows();
      if (data.length === 0) {
        toast.info("There is nothing to export.");
        return;
      }
      if (type === "Excel") exportToExcel({ data, fileName });
      if (type === "CSV") exportToCsv({ data, fileName });
      if (type === "PDF") {
        exportToPDF<TData>({
          data,
          columns: extractPDFColumnsFromTable<TData>(columns),
          title: fileName,
          fileName,
          settings,
        });
      }
      toast.success(`Exported ${data.length.toLocaleString()} rows.`, {
        description: "One file has up to 20,000 rows. Choose a shorter period if yours has more.",
      });
    } catch (error) {
      console.error("Export failed:", error);
      toast.error("The export failed. Check the connection and try again.");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className="gap-2 h-9" disabled={isLoading}>
          {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          Export
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[80px]">
        {(["Excel", "CSV", "PDF"] as const).map((type) => (
          <DropdownMenuItem key={type} onClick={() => save(type)}>
            {type}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
