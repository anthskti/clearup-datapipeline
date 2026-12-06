import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "@/lib/utils";

const buttonVariants = cva("inline-flex min-h-10 items-center justify-center gap-2 rounded-md border px-4 py-2 text-sm font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#8bc7ee] disabled:pointer-events-none disabled:opacity-55", {
  variants: {
    variant: {
      default: "border-[#e3e8ed] bg-white text-[#293844] hover:bg-[#f3f7fa]",
      primary: "border-[#0e4b84] bg-[#0e4b84] text-white hover:bg-[#0b3f70]",
      danger: "border-[#e3e8ed] bg-white text-[#923b39] hover:bg-[#fff0ee]",
    },
  },
  defaultVariants: { variant: "default" },
});

function Button({ className, variant, ...props }: React.ComponentProps<"button"> & VariantProps<typeof buttonVariants>) {
  return <button className={cn(buttonVariants({ variant }), className)} {...props} />;
}

export { Button, buttonVariants };
