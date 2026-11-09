"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { errorMessage, isApiError } from "@/lib/error-messages";
import { applyIssues } from "@/lib/forms";
import { CURRENCY_LABELS, currencySchema } from "@/lib/schemas/currency";
import { selectablePaymentModes, serviceFormSchema, type Service, type ServiceForm } from "@/lib/schemas/provider";
import { useCreateService, useUpdateService } from "../hooks";

const PAYMENT_LABELS = { FREE: "Free", PAY_ON_SITE: "Pay on site" } as const;
const FIELDS = ["title", "price", "duration", "bufferMinutes", "paymentMode", "currency"] as const;

function defaults(service: Service | null): ServiceForm {
  if (!service) return { title: "", price: "0", duration: 30, bufferMinutes: 0, paymentMode: "FREE", currency: "EUR" };
  return {
    title: service.title,
    price: service.price,
    duration: service.duration,
    bufferMinutes: service.bufferMinutes,
    currency: service.currency,
    // PAY_UPFRONT cannot exist yet; fall back so the select always has a valid value.
    paymentMode: service.paymentMode === "PAY_ON_SITE" ? "PAY_ON_SITE" : "FREE",
  };
}

/** Create (service = null) or edit. Mount with a `key` per service so the form resets. */
export function ServiceDialog({ open, onOpenChange, service }: { open: boolean; onOpenChange: (open: boolean) => void; service: Service | null }) {
  const create = useCreateService();
  const update = useUpdateService();
  const form = useForm<ServiceForm>({ resolver: zodResolver(serviceFormSchema), defaultValues: defaults(service) });
  const { errors } = form.formState;

  async function onSubmit(values: ServiceForm) {
    try {
      if (service) await update.mutateAsync({ id: service.id, input: values });
      else await create.mutateAsync(values);
      toast.success(service ? "Service updated" : "Service created");
      onOpenChange(false);
    } catch (err) {
      if (applyIssues(err, form.setError, FIELDS)) return;
      if (isApiError(err, "PAYMENT_MODE_UNSUPPORTED")) form.setError("paymentMode", { message: errorMessage(err) });
      else form.setError("root", { message: errorMessage(err) });
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{service ? "Edit service" : "New service"}</DialogTitle>
          <DialogDescription>What Consumers can book with you.</DialogDescription>
        </DialogHeader>
        <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-6">
          <FieldGroup>
            <Field data-invalid={!!errors.title}>
              <FieldLabel htmlFor="title">Title</FieldLabel>
              <Input id="title" aria-invalid={!!errors.title} {...form.register("title")} />
              <FieldError errors={[errors.title]} />
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field data-invalid={!!errors.price}>
                <FieldLabel htmlFor="price">Price</FieldLabel>
                <Input id="price" inputMode="decimal" aria-invalid={!!errors.price} {...form.register("price")} />
                <FieldError errors={[errors.price]} />
              </Field>
              <Field data-invalid={!!errors.currency}>
                <FieldLabel htmlFor="currency">Currency</FieldLabel>
                <Controller
                  control={form.control}
                  name="currency"
                  render={({ field }) => (
                    <Select
                      value={field.value}
                      onValueChange={(v) => v && field.onChange(v)}
                      items={currencySchema.options.map((c) => ({ value: c, label: CURRENCY_LABELS[c] }))}
                    >
                      <SelectTrigger id="currency" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {currencySchema.options.map((c) => (
                          <SelectItem key={c} value={c}>
                            {CURRENCY_LABELS[c]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
                <FieldError errors={[errors.currency]} />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <Field data-invalid={!!errors.duration}>
                <FieldLabel htmlFor="duration">Duration (minutes)</FieldLabel>
                <Input id="duration" type="number" min={5} max={1440} aria-invalid={!!errors.duration} {...form.register("duration", { valueAsNumber: true })} />
                <FieldError errors={[errors.duration]} />
              </Field>
              <Field data-invalid={!!errors.bufferMinutes}>
                <FieldLabel htmlFor="bufferMinutes">Buffer after (minutes)</FieldLabel>
                <Input id="bufferMinutes" type="number" min={0} max={240} aria-invalid={!!errors.bufferMinutes} {...form.register("bufferMinutes", { valueAsNumber: true })} />
                <FieldError errors={[errors.bufferMinutes]} />
              </Field>
            </div>
            <FieldDescription>The buffer is cleanup time after a booking that nobody else can book.</FieldDescription>
            <Field data-invalid={!!errors.paymentMode}>
              <FieldLabel htmlFor="paymentMode">Payment</FieldLabel>
              <Controller
                control={form.control}
                name="paymentMode"
                render={({ field }) => (
                  <Select
                    value={field.value}
                    onValueChange={(v) => v && field.onChange(v)}
                    items={selectablePaymentModes.map((m) => ({ value: m, label: PAYMENT_LABELS[m] }))}
                  >
                    <SelectTrigger id="paymentMode" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {selectablePaymentModes.map((mode) => (
                        <SelectItem key={mode} value={mode}>
                          {PAYMENT_LABELS[mode]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError errors={[errors.paymentMode]} />
            </Field>
            <FieldError errors={[errors.root]} />
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
