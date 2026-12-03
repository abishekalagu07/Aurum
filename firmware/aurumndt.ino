// AurumNDT firmware — Arduino Uno / Nano (adapt pins for ESP32)
// Counts pulses from the eddy current oscillator output(s) and prints one JSON line per reading.
// Pin 2 = high-frequency coil oscillator output (through a comparator / Schmitt trigger, 0–5 V square wave)
// Pin 3 = low-frequency coil oscillator output (optional — set HAS_LOW_FREQ false if you only have one coil)
// A0    = amplitude (optional, e.g. rectified + filtered coil voltage)

const unsigned long GATE_MS = 100;        // counting window -> 10 readings per second
volatile unsigned long countHi = 0, countLo = 0;
const bool HAS_LOW_FREQ = true;

void isrHi() { countHi++; }
void isrLo() { countLo++; }

void setup() {
  Serial.begin(115200);
  pinMode(2, INPUT); pinMode(3, INPUT);
  attachInterrupt(digitalPinToInterrupt(2), isrHi, RISING);
  if (HAS_LOW_FREQ) attachInterrupt(digitalPinToInterrupt(3), isrLo, RISING);
}

void loop() {
  noInterrupts(); countHi = 0; countLo = 0; interrupts();
  delay(GATE_MS);
  noInterrupts(); unsigned long h = countHi, l = countLo; interrupts();

  float fHi = h * (1000.0 / GATE_MS);     // Hz
  float fLo = l * (1000.0 / GATE_MS);
  float amp = analogRead(A0) * (5.0 / 1023.0);

  Serial.print("{\"f_hi\":"); Serial.print(fHi, 1);
  if (HAS_LOW_FREQ) { Serial.print(",\"f_lo\":"); Serial.print(fLo, 1); }
  Serial.print(",\"amp\":"); Serial.print(amp, 3);
  Serial.println("}");
}
