import React from "react";
import { DataGrid as MuiDataGrid } from "@mui/x-data-grid";

/**
 * The big table: sorting, column filters, paging, thousands of rows. For a short
 * list use <Table>. Import it from "ui/DataGrid" (not "ui"), so only the screens
 * that need it load it.
 */
export function DataGrid({ pageSize = 25, onRowClick, sx, ...rest }) {
  return (
    <MuiDataGrid
      disableRowSelectionOnClick
      columnHeaderHeight={40}
      rowHeight={52}
      pageSizeOptions={[25, 50, 100]}
      initialState={{ pagination: { paginationModel: { pageSize } } }}
      onRowClick={onRowClick}
      sx={{ ...(onRowClick ? { "& .MuiDataGrid-row": { cursor: "pointer" } } : null), ...sx }}
      {...rest}
    />
  );
}
