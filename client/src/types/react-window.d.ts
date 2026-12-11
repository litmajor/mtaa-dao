declare module 'react-window' {
  import type * as React from 'react';

  export interface ListChildComponentProps<T = any> {
    index: number;
    style: React.CSSProperties;
    data: T;
    isScrolling?: boolean;
  }

  export interface GridChildComponentProps<T = any> {
    columnIndex: number;
    rowIndex: number;
    style: React.CSSProperties;
    data: T;
    isScrolling?: boolean;
  }

  export interface CommonProps<T = any> {
    className?: string;
    initialScrollOffset?: number;
    itemData?: T;
    overscanCount?: number;
    useIsScrolling?: boolean;
    style?: React.CSSProperties;
    innerRef?: React.Ref<any>;
    outerRef?: React.Ref<any>;
  }

  export interface FixedSizeListProps<T = any> extends CommonProps<T> {
    height: number | string;
    width: number | string;
    itemCount: number;
    itemSize: number;
    layout?: 'vertical' | 'horizontal';
    itemKey?: (index: number, data: T) => React.Key;
    children: React.ComponentType<ListChildComponentProps<T>>;
  }

  export class FixedSizeList<T = any> extends React.Component<FixedSizeListProps<T>> {}
  export class VariableSizeList<T = any> extends React.Component<
    Omit<FixedSizeListProps<T>, 'itemSize'> & { itemSize: (index: number) => number }
  > {}
  export class FixedSizeGrid<T = any> extends React.Component<Record<string, any>> {}
  export class VariableSizeGrid<T = any> extends React.Component<Record<string, any>> {}
}
