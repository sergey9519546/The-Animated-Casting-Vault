"use client"

// Toaster wrapper around the sonner package — recovery shell edition.
// The full shadcn version derives the theme from next-themes; the vault is a
// permanently-dark product and the layout pins theme="dark" explicitly, so
// this wrapper just forwards props and keeps the import surface minimal.
import * as React from "react"
import { Toaster as Sonner } from "sonner"

type ToasterProps = React.ComponentProps<typeof Sonner>

const Toaster = ({ ...props }: ToasterProps) => {
  return <Sonner richColors closeButton {...props} />
}

export { Toaster }
