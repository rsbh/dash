import { Text } from 'ink';
import { Component, type ReactNode } from 'react';
import { useTheme } from '../theme/context.js';

type BoundaryProps = {
  children: ReactNode;
  /** Called with what the widget threw (the contract checks record it). */
  onError?: (error: Error) => void;
  /** When this changes (new options after a config save), the widget gets another try. */
  resetKey?: unknown;
};

function CrashView({ error }: { error: Error }) {
  const ui = useTheme();
  return (
    <Text color={ui.color.error} bold={ui.monochrome} wrap="wrap">
      This widget crashed: {error.message}
    </Text>
  );
}

type BoundaryState = { error?: Error; resetKey?: unknown };

/** Keeps one widget's crash inside its frame, so the rest of dash keeps working. */
export class WidgetBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  /** New options (a config save) give a crashed widget another try. */
  static getDerivedStateFromProps(
    props: BoundaryProps,
    state: BoundaryState,
  ): BoundaryState | null {
    return props.resetKey === state.resetKey
      ? null
      : { error: undefined, resetKey: props.resetKey };
  }

  override componentDidCatch(error: unknown) {
    this.props.onError?.(error instanceof Error ? error : new Error(String(error)));
  }

  override render() {
    return this.state.error ? <CrashView error={this.state.error} /> : this.props.children;
  }
}
