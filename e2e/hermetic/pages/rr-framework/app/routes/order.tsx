import { useParams } from "react-router";

export default function Order() {
  const { orderId } = useParams();
  return <h1 id="order">Order {orderId}</h1>;
}
