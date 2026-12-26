import { z } from "zod";

export const shopperDeliverySchema = z.object({
  pickup: z
    .object({
      location: z.string().optional(),
      instructions: z.string().optional(),
      hours: z.string().optional(),
    })
    .optional(),
  shipments: z
    .array(
      z.object({
        id: z.string(),
        status: z.string(),
        trackingUrl: z.url({ protocol: /^https$/ }).optional(),
      }),
    )
    .optional(),
});

export function DeliveryStatus({ delivery }: { delivery: z.infer<typeof shopperDeliverySchema> }) {
  return (
    <>
      {delivery.pickup && (
        <section aria-label="Pickup details">
          <h3>Pickup details</h3>
          {delivery.pickup.location && <p>{delivery.pickup.location}</p>}
          {delivery.pickup.hours && <p>{delivery.pickup.hours}</p>}
          {delivery.pickup.instructions && <p>{delivery.pickup.instructions}</p>}
        </section>
      )}
      {delivery.shipments && delivery.shipments.length > 0 && (
        <section aria-label="Shipment tracking">
          <h3>Shipment tracking</h3>
          <ul>
            {delivery.shipments.map((shipment) => (
              <li key={shipment.id}>
                {shipment.id.startsWith("manual-fulfillment:")
                  ? shipment.status
                  : `${shipment.id} · ${shipment.status}`}
                {shipment.trackingUrl && (
                  <>
                    {" "}
                    ·{" "}
                    <a href={shipment.trackingUrl} rel="noreferrer">
                      Track shipment
                    </a>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
