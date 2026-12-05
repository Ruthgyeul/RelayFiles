import { ErrorScreen } from "@/features/errors/ErrorScreen";
import { LINK_NOT_FOUND } from "@/shared/ui/error-presets";

export default function UploadLinkNotFound() {
  return <ErrorScreen preset={LINK_NOT_FOUND} />;
}
