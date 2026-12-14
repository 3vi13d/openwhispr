import { useAutoMeetingSummary } from "../hooks/useAutoMeetingSummary";

// Headless: writes the AI summary for meetings that just ended. A component of
// its own so its state never re-renders the whole control panel.
export default function AutoMeetingSummaryMount(): null {
  useAutoMeetingSummary();
  return null;
}
