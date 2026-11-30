import { Badge } from "@/components/ui/badge"

export function RequestedTicketType({ type }: { type: string | null }) {
  const label = type === "PURCHASE" ? "Purchase" : type === "COMPLIMENTARY" ? "Complimentary" : "Not recorded"
  return <Badge variant={type === "PURCHASE" ? "default" : "secondary"} className="text-sm">Requested ticket type: {label}</Badge>
}
