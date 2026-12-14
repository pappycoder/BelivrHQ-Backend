import { ValidateBy } from 'class-validator';
import { normalizeRecordingUrl, RECORDING_URL_ERROR } from './sermon-link-policy';

export const RecordingUrl = () =>
  ValidateBy({
    name: 'recordingUrl',
    validator: {
      validate: (value: unknown) => !!normalizeRecordingUrl(value),
      defaultMessage: () => RECORDING_URL_ERROR,
    },
  });
