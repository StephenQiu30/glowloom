export function allowToastInteraction(event: {
  target: EventTarget | null;
  preventDefault: () => void;
}) {
  if (
    event.target instanceof Element &&
    event.target.closest("[data-sonner-toast]")
  ) {
    event.preventDefault();
  }
}
