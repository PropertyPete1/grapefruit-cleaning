/** Takes the holiday rate off one booking, or puts it on, with old and new totals shown first. */
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { fmtMoney } from "./adminShared";
import { PriceChangeSummary } from "./SurchargeDecision";

export function BookingSurchargeDialog({
  booking,
  apply,
  onClose,
}: {
  booking: { id: number; reference: string };
  apply: boolean;
  onClose: () => void;
}) {
  const utils = trpc.useUtils();
  const preview = trpc.admin.surchargePreview.useQuery(
    { bookingId: booking.id, applySurcharge: apply },
    { staleTime: 0, gcTime: 0 }
  );
  const change = preview.data?.change ?? null;
  const save = trpc.admin.setBookingSurcharge.useMutation({
    onSuccess: () => {
      utils.admin.bookings.invalidate();
      toast.success(change ? `${booking.reference} is now ${fmtMoney(change.to)}` : `Holiday rate ${apply ? "on" : "off"} for ${booking.reference}`);
      onClose();
    },
    onError: error => {
      toast.error(error.message || "Couldn't change the holiday rate");
      preview.refetch();
    },
  });
  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {apply ? "Apply" : "Remove"} the holiday rate — {booking.reference}
          </DialogTitle>
          <DialogDescription>
            {apply
              ? "Adds the rate for this booking's date on top of its base price. Extras aren't affected."
              : "Takes the rate off this booking, and keeps it off if the date changes."}{" "}
            A deposit already paid stays as paid; the balance takes the difference. The customer isn't emailed.
          </DialogDescription>
        </DialogHeader>
        {preview.isLoading && (
          <p className="flex items-center text-sm text-muted-foreground">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Working out the new total…
          </p>
        )}
        {preview.isError && <p className="text-sm text-destructive">{preview.error.message}</p>}
        {change ? (
          <PriceChangeSummary change={change} />
        ) : (
          preview.data && <p className="text-sm text-muted-foreground">The total stays the same.</p>
        )}
        <Button
          className="w-full rounded-xl"
          disabled={!preview.isSuccess || preview.isFetching || save.isPending}
          onClick={() => save.mutate({ bookingId: booking.id, apply, confirmedTotalCents: change?.toTotalCents })}
        >
          {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {change ? `Confirm new total ${fmtMoney(change.to)}` : "Confirm"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
