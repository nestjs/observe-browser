import { OrderData } from "./order-data";

export default async function Order({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  return (
    <>
      <h1>Order {orderId}</h1>
      <OrderData orderId={orderId} />
    </>
  );
}
