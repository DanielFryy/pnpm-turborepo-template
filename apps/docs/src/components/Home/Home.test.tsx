import Home from "./Home";
import { render } from "setupTests";

it("renders the starter content", () => {
  const { getByText } = render(<Home />);
  expect(getByText("Deploy now")).toBeInTheDocument();
});
