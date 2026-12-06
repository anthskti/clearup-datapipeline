import * as React from "react";
import { cn } from "@/lib/utils";

function Input({ className, ...props }: React.ComponentProps<"input">) {
  return <input className={cn("min-h-10 w-full rounded-md border border-[#ccd5dd] bg-white px-3 py-2 text-sm outline-none placeholder:text-[#687783] focus-visible:ring-2 focus-visible:ring-[#8bc7ee] disabled:opacity-55", className)} {...props} />;
}

export { Input };
